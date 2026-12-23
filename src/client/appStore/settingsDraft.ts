import type {
  CookieSource,
  CookiesTestResponse,
  DeepSeekTestResponse,
  PublicSettings,
  SettingsUpdateInput,
  SupportedBrowser,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';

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

export interface SettingsDraftSnapshot extends SettingsDraftFields {
  readonly saveError: string | null;
  readonly pickError: string | null;
  readonly extensionFolderError: string | null;
  readonly deepSeekTestResult: DeepSeekTestResponse | null;
  readonly cookieTestResult: CookiesTestResponse | null;
  readonly showCookieMigrationNotice: boolean;
}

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

export interface SettingsDraftController {
  readonly api: SettingsDraft;
  getSnapshot: () => SettingsDraftSnapshot;
  syncFromSettings: (settings: PublicSettings) => SettingsDraftSnapshot;
  dispose: () => void;
}

export interface SettingsDraftControllerOptions {
  api: Pick<
    BiReelApiClient,
    'pickFolder' | 'warmupFolderPicker' | 'testDeepSeek' | 'testCookies' | 'openCompanionExtensionFolder'
  >;
  getSettings: () => PublicSettings | null;
  saveSettings: (patch: SettingsUpdateInput) => Promise<PublicSettings>;
  acknowledgeCookieMigrationNotice: () => Promise<void>;
  isDisposed: () => boolean;
  onChange: (snapshot: SettingsDraftSnapshot) => void;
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

const FIELD_NAMES: readonly FieldName[] = [
  'defaultDownloadDir',
  'apiKeyInput',
  'clearSavedApiKey',
  'baseUrl',
  'model',
  'ytDlpPath',
  'ffmpegPath',
  'cookieMode',
  'cookieBrowser',
];

function fieldGroup(field: FieldName) {
  if (field === 'cookieBrowser') return 'cookieMode';
  if (field === 'clearSavedApiKey') return 'apiKeyInput';
  return field;
}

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

function settingsPatch(fields: SettingsDraftFields, dirty: ReadonlyMap<FieldName, number>): SettingsUpdateInput {
  const patch: SettingsUpdateInput = {};
  if (dirty.has('defaultDownloadDir')) patch.defaultDownloadDir = fields.defaultDownloadDir.trim();
  if (dirty.has('cookieMode')) patch.cookieSource = selectedCookieSource(fields);
  if (dirty.has('ytDlpPath') || dirty.has('ffmpegPath')) {
    patch.binaries = {};
    if (dirty.has('ytDlpPath')) patch.binaries.ytDlpPath = fields.ytDlpPath.trim();
    if (dirty.has('ffmpegPath')) patch.binaries.ffmpegPath = fields.ffmpegPath.trim();
  }
  if (dirty.has('apiKeyInput') || dirty.has('model') || dirty.has('baseUrl')) {
    patch.deepseek = {};
    if (dirty.has('apiKeyInput')) {
      patch.deepseek.apiKey = fields.apiKeyInput;
      patch.deepseek.clearApiKey = fields.clearSavedApiKey;
    }
    if (dirty.has('model')) patch.deepseek.model = fields.model;
    if (dirty.has('baseUrl')) patch.deepseek.baseUrl = fields.baseUrl;
  }
  return patch;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function createSettingsDraftController({
  api,
  getSettings,
  saveSettings,
  acknowledgeCookieMigrationNotice,
  isDisposed,
  onChange,
}: SettingsDraftControllerOptions): SettingsDraftController {
  let snapshot: SettingsDraftSnapshot = {
    ...EMPTY_FIELDS,
    ...EMPTY_TRANSIENT,
  };
  const dirty = new Map<FieldName, number>();
  let open = false;
  let sessionRevision = 0;
  let editRevision = 0;
  let saveRevision = 0;
  let pickRevision = 0;
  let extensionFolderRevision = 0;
  let deepSeekRevision = 0;
  let cookieRevision = 0;
  let noticeSeen = false;

  const isSessionStale = (sessionAtStart: number) => isDisposed() || !open || sessionRevision !== sessionAtStart;

  const triggerMigrationNotice = (settings: PublicSettings | null): boolean => {
    if (!open || noticeSeen || !settings?.cookieMigrationNotice) return false;
    noticeSeen = true;
    acknowledgeCookieMigrationNotice().catch(() => undefined);
    return true;
  };

  const commit = (next: Partial<SettingsDraftSnapshot>, emit: boolean): SettingsDraftSnapshot => {
    if (isDisposed()) return snapshot;
    const modeChanged = next.cookieMode !== undefined && next.cookieMode !== snapshot.cookieMode;
    if (modeChanged) extensionFolderRevision += 1;
    snapshot = { ...snapshot, ...next, ...(modeChanged ? { extensionFolderError: null } : {}) };
    if (emit) onChange(snapshot);
    return snapshot;
  };

  const edit = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (isDisposed() || !open) return;
    editRevision += 1;
    for (const field of FIELD_NAMES) if (field in changes) dirty.set(fieldGroup(field), editRevision);
    commit({ ...extra, ...changes, saveError: null }, true);
  };

  const editDeepSeek = (changes: Partial<SettingsDraftFields>) => {
    if (isDisposed() || !open) return;
    deepSeekRevision += 1;
    edit(changes, { deepSeekTestResult: null });
  };

  const editCookieSource = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (isDisposed() || !open) return;
    cookieRevision += 1;
    edit(changes, { ...extra, cookieTestResult: null });
  };

  const hydrateUntouched = (settings: PublicSettings, emit: boolean): SettingsDraftSnapshot => {
    const persisted = fieldsFrom(settings, snapshot);
    const keep = <K extends FieldName>(field: K): SettingsDraftFields[K] =>
      dirty.has(fieldGroup(field)) ? snapshot[field] : persisted[field];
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
      next.apiKeyInput !== snapshot.apiKeyInput ||
      next.clearSavedApiKey !== snapshot.clearSavedApiKey ||
      next.baseUrl !== snapshot.baseUrl ||
      next.model !== snapshot.model;
    const cookieChanged =
      next.cookieMode !== snapshot.cookieMode ||
      next.cookieBrowser !== snapshot.cookieBrowser ||
      next.ytDlpPath !== snapshot.ytDlpPath;
    if (deepSeekChanged) deepSeekRevision += 1;
    if (cookieChanged) cookieRevision += 1;
    const showNotice = triggerMigrationNotice(settings);
    return commit(
      {
        ...next,
        ...(deepSeekChanged ? { deepSeekTestResult: null } : {}),
        ...(cookieChanged ? { cookieTestResult: null } : {}),
        ...(showNotice ? { showCookieMigrationNotice: true } : {}),
      },
      emit,
    );
  };

  const resetSession = () => {
    dirty.clear();
    noticeSeen = false;
    const settings = getSettings();
    const fields = settings ? fieldsFrom(settings, EMPTY_FIELDS) : EMPTY_FIELDS;
    const showNotice = triggerMigrationNotice(settings);
    commit(
      {
        ...fields,
        ...EMPTY_TRANSIENT,
        showCookieMigrationNotice: showNotice,
      },
      true,
    );
  };

  const draftApi: SettingsDraft = {
    open() {
      if (isDisposed()) return;
      open = true;
      sessionRevision += 1;
      resetSession();
      void api.warmupFolderPicker().catch(() => {});
    },

    close() {
      if (!open || isDisposed()) return;
      open = false;
      sessionRevision += 1;
      resetSession();
    },

    setDefaultDownloadDir(value) {
      if (isDisposed() || !open) return;
      pickRevision += 1;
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
      saveRevision += 1;
      const revision = saveRevision;
      const sessionAtStart = sessionRevision;
      const editRevisionAtStart = editRevision;
      const patch = settingsPatch(snapshot, dirty);
      commit({ saveError: null }, true);
      const isCurrent = () =>
        !isSessionStale(sessionAtStart) && saveRevision === revision && editRevision === editRevisionAtStart;
      try {
        const settings = await saveSettings(patch);
        if (isSessionStale(sessionAtStart)) return { saved: false };
        for (const [field, editedAt] of dirty) {
          if (editedAt <= editRevisionAtStart) dirty.delete(field);
        }
        hydrateUntouched(getSettings() ?? settings, true);
        return { saved: isCurrent() };
      } catch (err) {
        if (isDisposed() || (err instanceof DOMException && err.name === 'AbortError')) {
          return { saved: false };
        }
        const detached = !open || sessionRevision !== sessionAtStart;
        if (!detached && revision !== saveRevision) {
          return { saved: false };
        }
        const message = messageOf(err, '保存设置失败') || '保存设置失败';
        if (detached) {
          return { saved: false, detachedError: message };
        }
        commit({ saveError: message }, true);
        return { saved: false };
      }
    },

    async openCompanionExtensionFolder() {
      if (isDisposed() || !open) return;
      extensionFolderRevision += 1;
      const revision = extensionFolderRevision;
      const sessionAtStart = sessionRevision;
      commit({ extensionFolderError: null }, true);
      try {
        await api.openCompanionExtensionFolder();
      } catch (err) {
        if (isSessionStale(sessionAtStart) || revision !== extensionFolderRevision) return;
        commit({ extensionFolderError: messageOf(err, '打开扩展文件夹失败') }, true);
      }
    },

    async pickFolder() {
      if (isDisposed() || !open) return;
      pickRevision += 1;
      const revision = pickRevision;
      const sessionAtStart = sessionRevision;
      commit({ pickError: null }, true);
      try {
        const result = await api.pickFolder(snapshot.defaultDownloadDir || undefined);
        if (isSessionStale(sessionAtStart) || pickRevision !== revision) return;
        if (!result.cancelled && result.path) edit({ defaultDownloadDir: result.path });
      } catch (err) {
        if (isSessionStale(sessionAtStart) || pickRevision !== revision) return;
        commit({ pickError: messageOf(err, '打开原生文件夹选择器失败') }, true);
      }
    },

    async testDeepSeek() {
      if (isDisposed() || !open) return;
      deepSeekRevision += 1;
      const revision = deepSeekRevision;
      const sessionAtStart = sessionRevision;
      const { apiKeyInput, baseUrl, model, clearSavedApiKey } = snapshot;
      commit({ deepSeekTestResult: null }, true);
      let result: DeepSeekTestResponse;
      try {
        result = await api.testDeepSeek({ apiKey: apiKeyInput, baseUrl, model, clearApiKey: clearSavedApiKey });
      } catch (err) {
        result = { ok: false, message: messageOf(err, '连通性测试失败'), model, baseUrl, latencyMs: 0 };
      }
      if (isSessionStale(sessionAtStart) || deepSeekRevision !== revision) return;
      commit({ deepSeekTestResult: result }, true);
    },

    async testCookies() {
      if (isDisposed() || !open) return;
      cookieRevision += 1;
      const revision = cookieRevision;
      const sessionAtStart = sessionRevision;
      const fields = snapshot;
      const ytDlpPath = fields.ytDlpPath.trim();
      commit({ cookieTestResult: null }, true);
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
      if (isSessionStale(sessionAtStart) || cookieRevision !== revision) return;
      commit({ cookieTestResult: result }, true);
    },
  };

  return {
    api: draftApi,
    getSnapshot: () => snapshot,
    syncFromSettings: (settings) => hydrateUntouched(settings, false),
    dispose() {
      open = false;
      sessionRevision += 1;
    },
  };
}
