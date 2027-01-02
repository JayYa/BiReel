import type {
  CookieSource,
  CookiesTestResponse,
  DeepSeekTestResponse,
  PublicSettings,
  SettingsUpdateInput,
  SupportedBrowser,
} from '../../shared/types.js';
import { type BiReelApiClient, errorMessage } from '../api.js';
import { createRequestGuard } from './requestGuard.js';

interface SettingsDraftFields {
  readonly defaultDownloadDir: string;
  readonly apiKeyInput: string;
  readonly clearSavedApiKey: boolean;
  readonly baseUrl: string;
  readonly model: string;
  readonly ytDlpPath: string;
  readonly ffmpegPath: string;
  readonly cookieMode: CookieSource['mode'];
  readonly cookieBrowser: SupportedBrowser;
}

type FieldName = keyof SettingsDraftFields;

interface SettingsDraftSnapshot extends SettingsDraftFields {
  readonly saveError: string | null;
  readonly pickError: string | null;
  readonly extensionFolderError: string | null;
  readonly deepSeekTestResult: DeepSeekTestResponse | null;
  readonly cookieTestResult: CookiesTestResponse | null;
  readonly showCookieMigrationNotice: boolean;
}

const EMPTY_FIELDS: SettingsDraftFields = {
  defaultDownloadDir: '',
  apiKeyInput: '',
  clearSavedApiKey: false,
  baseUrl: '',
  model: '',
  ytDlpPath: '',
  ffmpegPath: '',
  cookieMode: 'none',
  cookieBrowser: 'firefox',
};

const EMPTY_TRANSIENT = {
  saveError: null,
  pickError: null,
  extensionFolderError: null,
  deepSeekTestResult: null,
  cookieTestResult: null,
  showCookieMigrationNotice: false,
} as const;

function fieldsFrom(settings: PublicSettings, current: SettingsDraftFields): SettingsDraftFields {
  const { cookieSource } = settings;
  return {
    defaultDownloadDir: settings.defaultDownloadDir,
    apiKeyInput: '',
    clearSavedApiKey: false,
    baseUrl: settings.deepseek.baseUrl,
    model: settings.deepseek.model,
    ytDlpPath: settings.binaries.ytDlpPath,
    ffmpegPath: settings.binaries.ffmpegPath,
    cookieMode: cookieSource.mode,
    cookieBrowser: cookieSource.mode === 'browser' ? cookieSource.browser : current.cookieBrowser,
  };
}

function selectedCookieSource({ cookieMode, cookieBrowser }: SettingsDraftFields): CookieSource {
  if (cookieMode === 'browser') return { mode: 'browser', browser: cookieBrowser };
  if (cookieMode === 'extension') return { mode: 'extension' };
  return { mode: 'none' };
}

interface FieldRule {
  readonly fields: readonly FieldName[];
  readonly invalidates: 'deepSeek' | 'cookie' | null;
  readonly write: (patch: SettingsUpdateInput, draft: SettingsDraftFields) => void;
}

function defineFieldRules<const T extends readonly FieldRule[]>(
  rules: T &
    (FieldName extends T[number]['fields'][number]
      ? unknown
      : { missing: Exclude<FieldName, T[number]['fields'][number]> }),
): readonly FieldRule[] {
  return rules;
}

const FIELD_RULES = defineFieldRules([
  {
    fields: ['defaultDownloadDir'],
    invalidates: null,
    write(patch, draft) {
      patch.defaultDownloadDir = draft.defaultDownloadDir.trim();
    },
  },
  {
    fields: ['cookieMode', 'cookieBrowser'],
    invalidates: 'cookie',
    write(patch, draft) {
      patch.cookieSource = selectedCookieSource(draft);
    },
  },
  {
    fields: ['ytDlpPath'],
    invalidates: 'cookie',
    write(patch, draft) {
      (patch.binaries ??= {}).ytDlpPath = draft.ytDlpPath.trim();
    },
  },
  {
    fields: ['ffmpegPath'],
    invalidates: null,
    write(patch, draft) {
      (patch.binaries ??= {}).ffmpegPath = draft.ffmpegPath.trim();
    },
  },
  {
    fields: ['apiKeyInput', 'clearSavedApiKey'],
    invalidates: 'deepSeek',
    write(patch, draft) {
      const deepseek = (patch.deepseek ??= {});
      deepseek.apiKey = draft.apiKeyInput;
      deepseek.clearApiKey = draft.clearSavedApiKey;
    },
  },
  {
    fields: ['model'],
    invalidates: 'deepSeek',
    write(patch, draft) {
      (patch.deepseek ??= {}).model = draft.model;
    },
  },
  {
    fields: ['baseUrl'],
    invalidates: 'deepSeek',
    write(patch, draft) {
      (patch.deepseek ??= {}).baseUrl = draft.baseUrl;
    },
  },
]);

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
  settingsDraft: { ...EMPTY_FIELDS, ...EMPTY_TRANSIENT },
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
  const dirty = new Map<FieldRule, number>();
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

  const prepareDraftUpdate = (next: Partial<SettingsDraftSnapshot>): SettingsDraftSnapshot => {
    const current = getSnapshot().settingsDraft;
    if (isDisposed()) return current;
    const modeChanged = next.cookieMode !== undefined && next.cookieMode !== current.cookieMode;
    if (modeChanged) extensionFolderRequests.invalidate();
    return { ...current, ...next, ...(modeChanged ? { extensionFolderError: null } : {}) };
  };

  const commitDraft = (next: Partial<SettingsDraftSnapshot>) => {
    if (!isDisposed()) publish({ settingsDraft: prepareDraftUpdate(next) });
  };

  function invalidateTest(test: FieldRule['invalidates']): Partial<SettingsDraftSnapshot> {
    if (test === 'deepSeek') {
      deepSeekRequests.invalidate();
      return { deepSeekTestResult: null };
    }
    if (test === 'cookie') {
      cookieRequests.invalidate();
      return { cookieTestResult: null };
    }
    return {};
  }

  const edit = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (isDisposed() || !open) return;
    editRevision += 1;
    const next = { ...extra, ...changes, saveError: null };
    for (const rule of FIELD_RULES) {
      if (!rule.fields.some((key) => key in changes)) continue;
      dirty.set(rule, editRevision);
      Object.assign(next, invalidateTest(rule.invalidates));
    }
    commitDraft(next);
  };

  const hydrateUntouched = (settings: PublicSettings): SettingsDraftSnapshot => {
    const current = getSnapshot().settingsDraft;
    const next = { ...current, ...fieldsFrom(settings, current) };
    const preserve = <K extends FieldName>(key: K) => {
      next[key] = current[key];
    };
    for (const rule of FIELD_RULES) {
      if (dirty.has(rule)) rule.fields.forEach(preserve);
      else if (rule.fields.some((key) => next[key] !== current[key]))
        Object.assign(next, invalidateTest(rule.invalidates));
    }
    if (triggerMigrationNotice(settings)) next.showCookieMigrationNotice = true;
    return prepareDraftUpdate(next);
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
      edit(value.trim() ? { apiKeyInput: value, clearSavedApiKey: false } : { apiKeyInput: value }),
    markSavedApiKeyForRemoval: () => edit({ apiKeyInput: '', clearSavedApiKey: true }),
    setBaseUrl: (value) => edit({ baseUrl: value }),
    setModel: (value) => edit({ model: value }),
    setYtDlpPath: (value) => edit({ ytDlpPath: value }),
    setFfmpegPath: (value) => edit({ ffmpegPath: value }),
    setCookieMode: (mode) => edit({ cookieMode: mode }, { showCookieMigrationNotice: false }),
    setCookieBrowser: (browser) => edit({ cookieBrowser: browser }),

    async save() {
      if (isDisposed() || !open) return { saved: false };
      const isLatest = saveRequests.begin();
      const sessionAtStart = session;
      const editRevisionAtStart = editRevision;
      const currentDraft = getSnapshot().settingsDraft;
      const patch: SettingsUpdateInput = {};
      for (const rule of dirty.keys()) rule.write(patch, currentDraft);
      if (currentDraft.saveError !== null) commitDraft({ saveError: null });
      const isCurrent = () => !isSessionStale(sessionAtStart) && isLatest() && editRevision === editRevisionAtStart;
      try {
        const settings = await saveSettings(patch);
        if (isDisposed()) return { saved: false };
        if (isSessionStale(sessionAtStart)) {
          publish(savedState(settings, open ? hydrateUntouched(settings) : getSnapshot().settingsDraft));
          return { saved: false };
        }
        for (const [rule, editedAt] of dirty) {
          if (editedAt <= editRevisionAtStart) dirty.delete(rule);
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
        const message = errorMessage(err, '保存设置失败');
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
        commitDraft({ extensionFolderError: errorMessage(err, '打开扩展文件夹失败') });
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
        commitDraft({ pickError: errorMessage(err, '打开原生文件夹选择器失败') });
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
        result = { ok: false, message: errorMessage(err, '连通性测试失败'), model, baseUrl, latencyMs: 0 };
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
          failure: { kind: 'unknown', message: errorMessage(err, 'Cookies 有效性检测失败') },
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
