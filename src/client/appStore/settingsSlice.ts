import type {
  CookieSource,
  CookiesTestResponse,
  DeepSeekTestResponse,
  PublicSettings,
  SettingsUpdateInput,
  SupportedBrowser,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import { messageOf } from './messageOf.js';
import { createRequestGuard } from './requestGuard.js';
import {
  EMPTY_FIELDS,
  EMPTY_TRANSIENT,
  FIELD_NAMES,
  INITIAL_SETTINGS_DRAFT_SNAPSHOT,
  fieldGroup,
  fieldsFrom,
  selectedCookieSource,
  settingsPatch,
  type FieldName,
  type SettingsDraftFields,
  type SettingsDraftSnapshot,
} from './settingsDraftFields.js';

export type { SettingsDraftSnapshot } from './settingsDraftFields.js';

export type SettingsDraftSaveOutcome =
  | { readonly saved: true }
  | { readonly saved: false; readonly detachedError?: string };

export interface SettingsDraft {
  open: () => void;
  close: () => void;
  setDefaultDownloadDir: (value: string) => void;
  setApiKeyInput: (value: string) => void;
  markSavedApiKeyForRemoval: () => void;
  setBaseUrl: (value: string) => void;
  setModel: (value: string) => void;
  setYtDlpPath: (value: string) => void;
  setFfmpegPath: (value: string) => void;
  setCookieMode: (mode: CookieSource['mode']) => void;
  setCookieBrowser: (browser: SupportedBrowser) => void;
  save: () => Promise<SettingsDraftSaveOutcome>;
  pickFolder: () => Promise<void>;
  openCompanionExtensionFolder: () => Promise<void>;
  testDeepSeek: () => Promise<void>;
  testCookies: () => Promise<void>;
}

export interface SettingsState {
  readonly settings: PublicSettings | null;
  readonly settingsDraft: SettingsDraftSnapshot;
  readonly translationConfigured: boolean;
}

export interface SettingsApi {
  readonly settingsDraft: SettingsDraft;
}

export const INITIAL_SETTINGS_STATE: SettingsState = {
  settings: null,
  settingsDraft: INITIAL_SETTINGS_DRAFT_SNAPSHOT,
  translationConfigured: true,
};

export function createSettingsSlice(
  api: BiReelApiClient,
  getSnapshot: () => SettingsState,
  publish: (patch: Partial<SettingsState>) => void,
  isDisposed: () => boolean,
  onSettingsSaved: () => void,
) {
  let settingsRevision = 0;
  let pendingSave: Promise<PublicSettings> | undefined;
  const dirty = new Map<FieldName, number>();
  let open = false;
  let session = Symbol();
  let editRevision = 0;
  const saveRequests = createRequestGuard();
  const pickRequests = createRequestGuard();
  const extensionFolderRequests = createRequestGuard();
  const deepSeekRequests = createRequestGuard();
  const cookieRequests = createRequestGuard();
  let noticeSeen = false;

  const isSessionStale = (sessionAtStart: symbol) => isDisposed() || !open || session !== sessionAtStart;

  const savedState = (settings: PublicSettings, settingsDraft: SettingsDraftSnapshot): SettingsState => ({
    settings,
    settingsDraft,
    translationConfigured: settings.translationConfigured,
  });

  const saveSettings = (patch: SettingsUpdateInput): Promise<PublicSettings> => {
    const write = async () => {
      if (isDisposed()) throw new DOMException('AppStore disposed', 'AbortError');
      const settings = await api.updateSettings(patch);
      settingsRevision += 1;
      onSettingsSaved();
      return settings;
    };
    const result = pendingSave ? pendingSave.then(write, write) : write();
    pendingSave = result;
    return result.finally(() => {
      if (pendingSave === result) pendingSave = undefined;
    });
  };

  const acknowledgeCookieMigrationNotice = async () => {
    const settingsAtStart = settingsRevision;
    const settings = await api.markCookieMigrationNoticeSeen().catch(() => null);
    if (!isDisposed() && settings && settingsAtStart === settingsRevision) {
      settingsRevision += 1;
      publish(savedState(settings, hydrateUntouched(settings)));
    }
  };

  const triggerMigrationNotice = (settings: PublicSettings | null): boolean => {
    if (!open || noticeSeen || !settings?.cookieMigrationNotice) return false;
    noticeSeen = true;
    acknowledgeCookieMigrationNotice().catch(() => undefined);
    return true;
  };

  const nextDraft = (next: Partial<SettingsDraftSnapshot>): SettingsDraftSnapshot => {
    const current = getSnapshot().settingsDraft;
    if (isDisposed()) return current;
    const modeChanged = next.cookieMode !== undefined && next.cookieMode !== current.cookieMode;
    if (modeChanged) extensionFolderRequests.invalidate();
    return { ...current, ...next, ...(modeChanged ? { extensionFolderError: null } : {}) };
  };

  const commitDraft = (next: Partial<SettingsDraftSnapshot>) => {
    if (!isDisposed()) publish({ settingsDraft: nextDraft(next) });
  };

  const edit = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (isDisposed() || !open) return;
    editRevision += 1;
    for (const field of FIELD_NAMES) if (field in changes) dirty.set(fieldGroup(field), editRevision);
    commitDraft({ ...extra, ...changes, saveError: null });
  };

  const editDeepSeek = (changes: Partial<SettingsDraftFields>) => {
    if (isDisposed() || !open) return;
    deepSeekRequests.invalidate();
    edit(changes, { deepSeekTestResult: null });
  };

  const editCookieSource = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (isDisposed() || !open) return;
    cookieRequests.invalidate();
    edit(changes, { ...extra, cookieTestResult: null });
  };

  const hydrateUntouched = (settings: PublicSettings): SettingsDraftSnapshot => {
    const current = getSnapshot().settingsDraft;
    const persisted = fieldsFrom(settings, current);
    const keep = <K extends FieldName>(field: K): SettingsDraftFields[K] =>
      dirty.has(fieldGroup(field)) ? current[field] : persisted[field];
    const next: SettingsDraftFields = {
      defaultDownloadDir: keep('defaultDownloadDir'),
      apiKeyInput: keep('apiKeyInput'),
      clearSavedApiKey: keep('clearSavedApiKey'),
      baseUrl: keep('baseUrl'),
      model: keep('model'),
      ytDlpPath: keep('ytDlpPath'),
      ffmpegPath: keep('ffmpegPath'),
      cookieMode: keep('cookieMode'),
      cookieBrowser: keep('cookieBrowser'),
    };
    const deepSeekChanged =
      next.apiKeyInput !== current.apiKeyInput ||
      next.clearSavedApiKey !== current.clearSavedApiKey ||
      next.baseUrl !== current.baseUrl ||
      next.model !== current.model;
    const cookieChanged =
      next.cookieMode !== current.cookieMode ||
      next.cookieBrowser !== current.cookieBrowser ||
      next.ytDlpPath !== current.ytDlpPath;
    if (deepSeekChanged) deepSeekRequests.invalidate();
    if (cookieChanged) cookieRequests.invalidate();
    const showNotice = triggerMigrationNotice(settings);
    return nextDraft({
      ...next,
      ...(deepSeekChanged ? { deepSeekTestResult: null } : {}),
      ...(cookieChanged ? { cookieTestResult: null } : {}),
      ...(showNotice ? { showCookieMigrationNotice: true } : {}),
    });
  };

  const resetSession = () => {
    dirty.clear();
    noticeSeen = false;
    const { settings } = getSnapshot();
    const fields = settings ? fieldsFrom(settings, EMPTY_FIELDS) : EMPTY_FIELDS;
    const showNotice = triggerMigrationNotice(settings);
    commitDraft({
      ...fields,
      ...EMPTY_TRANSIENT,
      showCookieMigrationNotice: showNotice,
    });
  };

  const beginInitialLoad = () => {
    const settingsAtStart = settingsRevision;
    return (settings: PublicSettings): Partial<SettingsState> => {
      if (settingsAtStart !== settingsRevision) return {};
      settingsRevision += 1;
      return savedState(settings, hydrateUntouched(settings));
    };
  };

  const draftApi: SettingsDraft = {
    open() {
      if (isDisposed()) return;
      open = true;
      session = Symbol();
      resetSession();
      void api.warmupFolderPicker().catch(() => {});
    },

    close() {
      if (!open || isDisposed()) return;
      open = false;
      session = Symbol();
      resetSession();
    },

    setDefaultDownloadDir(value) {
      if (isDisposed() || !open) return;
      pickRequests.invalidate();
      edit({ defaultDownloadDir: value }, { pickError: null });
    },
    setApiKeyInput: (value) =>
      editDeepSeek(value.trim() ? { apiKeyInput: value, clearSavedApiKey: false } : { apiKeyInput: value }),
    markSavedApiKeyForRemoval: () => editDeepSeek({ apiKeyInput: '', clearSavedApiKey: true }),
    setBaseUrl: (value) => editDeepSeek({ baseUrl: value }),
    setModel: (value) => editDeepSeek({ model: value }),
    setYtDlpPath: (value) => editCookieSource({ ytDlpPath: value }),
    setFfmpegPath: (value) => edit({ ffmpegPath: value }),
    setCookieMode: (mode) => editCookieSource({ cookieMode: mode }, { showCookieMigrationNotice: false }),
    setCookieBrowser: (browser) => editCookieSource({ cookieBrowser: browser }),

    async save() {
      if (isDisposed() || !open) return { saved: false };
      const isLatest = saveRequests.begin();
      const sessionAtStart = session;
      const editRevisionAtStart = editRevision;
      const currentDraft = getSnapshot().settingsDraft;
      const patch = settingsPatch(currentDraft, dirty);
      if (currentDraft.saveError !== null) commitDraft({ saveError: null });
      const isCurrent = () => !isSessionStale(sessionAtStart) && isLatest() && editRevision === editRevisionAtStart;
      try {
        const settings = await saveSettings(patch);
        if (isDisposed()) return { saved: false };
        if (isSessionStale(sessionAtStart)) {
          publish(savedState(settings, open ? hydrateUntouched(settings) : getSnapshot().settingsDraft));
          return { saved: false };
        }
        for (const [field, editedAt] of dirty) {
          if (editedAt <= editRevisionAtStart) dirty.delete(field);
        }
        publish(savedState(settings, hydrateUntouched(settings)));
        return { saved: isCurrent() };
      } catch (err) {
        if (isDisposed() || (err instanceof DOMException && err.name === 'AbortError')) {
          return { saved: false };
        }
        const detached = !open || session !== sessionAtStart;
        if (!detached && !isLatest()) {
          return { saved: false };
        }
        const message = messageOf(err, '保存设置失败');
        if (detached) {
          return { saved: false, detachedError: message };
        }
        commitDraft({ saveError: message });
        return { saved: false };
      }
    },

    async openCompanionExtensionFolder() {
      if (isDisposed() || !open) return;
      const isLatest = extensionFolderRequests.begin();
      const sessionAtStart = session;
      commitDraft({ extensionFolderError: null });
      try {
        await api.openCompanionExtensionFolder();
      } catch (err) {
        if (isSessionStale(sessionAtStart) || !isLatest()) return;
        commitDraft({ extensionFolderError: messageOf(err, '打开扩展文件夹失败') });
      }
    },

    async pickFolder() {
      if (isDisposed() || !open) return;
      const isLatest = pickRequests.begin();
      const sessionAtStart = session;
      commitDraft({ pickError: null });
      try {
        const result = await api.pickFolder(getSnapshot().settingsDraft.defaultDownloadDir || undefined);
        if (isSessionStale(sessionAtStart) || !isLatest()) return;
        if (!result.cancelled && result.path) edit({ defaultDownloadDir: result.path });
      } catch (err) {
        if (isSessionStale(sessionAtStart) || !isLatest()) return;
        commitDraft({ pickError: messageOf(err, '打开原生文件夹选择器失败') });
      }
    },

    async testDeepSeek() {
      if (isDisposed() || !open) return;
      const isLatest = deepSeekRequests.begin();
      const sessionAtStart = session;
      const { apiKeyInput, baseUrl, model, clearSavedApiKey } = getSnapshot().settingsDraft;
      commitDraft({ deepSeekTestResult: null });
      let result: DeepSeekTestResponse;
      try {
        result = await api.testDeepSeek({ apiKey: apiKeyInput, baseUrl, model, clearApiKey: clearSavedApiKey });
      } catch (err) {
        result = { ok: false, message: messageOf(err, '连通性测试失败'), model, baseUrl, latencyMs: 0 };
      }
      if (isSessionStale(sessionAtStart) || !isLatest()) return;
      commitDraft({ deepSeekTestResult: result });
    },

    async testCookies() {
      if (isDisposed() || !open) return;
      const isLatest = cookieRequests.begin();
      const sessionAtStart = session;
      const fields = getSnapshot().settingsDraft;
      const ytDlpPath = fields.ytDlpPath.trim();
      commitDraft({ cookieTestResult: null });
      let result: CookiesTestResponse;
      try {
        result = await api.testCookies({
          cookieSource: selectedCookieSource(fields),
          ...(ytDlpPath ? { ytDlpPath } : {}),
        });
      } catch (err) {
        result = {
          ok: false,
          mode: fields.cookieMode,
          failure: { kind: 'unknown', message: messageOf(err, 'Cookies 有效性检测失败') },
          latencyMs: 0,
        };
      }
      if (isSessionStale(sessionAtStart) || !isLatest()) return;
      commitDraft({ cookieTestResult: result });
    },
  };

  return {
    actions: { settingsDraft: draftApi } satisfies SettingsApi,
    beginInitialLoad,
    dispose() {
      open = false;
      session = Symbol();
    },
  };
}
