import { createRequestGuard } from './requestGuard.js';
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
  hydrateUntouched: (settings: PublicSettings) => SettingsDraftSnapshot;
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
  onSaved: (settings: PublicSettings, draft: SettingsDraftSnapshot) => void;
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
  return Error.isError(err) ? err.message : fallback;
}

export function createSettingsDraftController({
  api,
  getSettings,
  saveSettings,
  acknowledgeCookieMigrationNotice,
  isDisposed,
  onChange,
  onSaved,
}: SettingsDraftControllerOptions): SettingsDraftController {
  let snapshot: SettingsDraftSnapshot = {
    ...EMPTY_FIELDS,
    ...EMPTY_TRANSIENT,
  };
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

  const triggerMigrationNotice = (settings: PublicSettings | null): boolean => {
    if (!open || noticeSeen || !settings?.cookieMigrationNotice) return false;
    noticeSeen = true;
    acknowledgeCookieMigrationNotice().catch(() => undefined);
    return true;
  };

  const update = (next: Partial<SettingsDraftSnapshot>): SettingsDraftSnapshot => {
    if (isDisposed()) return snapshot;
    const modeChanged = next.cookieMode !== undefined && next.cookieMode !== snapshot.cookieMode;
    if (modeChanged) extensionFolderRequests.invalidate();
    snapshot = { ...snapshot, ...next, ...(modeChanged ? { extensionFolderError: null } : {}) };

    return snapshot;
  };

  const commit = (next: Partial<SettingsDraftSnapshot>) => {
    if (!isDisposed()) onChange(update(next));
  };
  const edit = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (isDisposed() || !open) return;
    editRevision += 1;
    for (const field of FIELD_NAMES) if (field in changes) dirty.set(fieldGroup(field), editRevision);
    commit({ ...extra, ...changes, saveError: null });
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
    if (deepSeekChanged) deepSeekRequests.invalidate();
    if (cookieChanged) cookieRequests.invalidate();
    const showNotice = triggerMigrationNotice(settings);
    return update({
      ...next,
      ...(deepSeekChanged ? { deepSeekTestResult: null } : {}),
      ...(cookieChanged ? { cookieTestResult: null } : {}),
      ...(showNotice ? { showCookieMigrationNotice: true } : {}),
    });
  };

  const resetSession = () => {
    dirty.clear();
    noticeSeen = false;
    const settings = getSettings();
    const fields = settings ? fieldsFrom(settings, EMPTY_FIELDS) : EMPTY_FIELDS;
    const showNotice = triggerMigrationNotice(settings);
    commit({
      ...fields,
      ...EMPTY_TRANSIENT,
      showCookieMigrationNotice: showNotice,
    });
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
      const patch = settingsPatch(snapshot, dirty);
      if (snapshot.saveError !== null) commit({ saveError: null });
      const isCurrent = () => !isSessionStale(sessionAtStart) && isLatest() && editRevision === editRevisionAtStart;
      try {
        const settings = await saveSettings(patch);
        if (isDisposed()) return { saved: false };
        if (isSessionStale(sessionAtStart)) {
          onSaved(settings, open ? hydrateUntouched(settings) : snapshot);
          return { saved: false };
        }
        for (const [field, editedAt] of dirty) {
          if (editedAt <= editRevisionAtStart) dirty.delete(field);
        }
        onSaved(settings, hydrateUntouched(settings));
        return { saved: isCurrent() };
      } catch (err) {
        if (isDisposed() || (err instanceof DOMException && err.name === 'AbortError')) {
          return { saved: false };
        }
        const detached = !open || session !== sessionAtStart;
        if (!detached && !isLatest()) {
          return { saved: false };
        }
        const message = messageOf(err, '保存设置失败') || '保存设置失败';
        if (detached) {
          return { saved: false, detachedError: message };
        }
        commit({ saveError: message });
        return { saved: false };
      }
    },

    async openCompanionExtensionFolder() {
      if (isDisposed() || !open) return;
      const isLatest = extensionFolderRequests.begin();
      const sessionAtStart = session;
      commit({ extensionFolderError: null });
      try {
        await api.openCompanionExtensionFolder();
      } catch (err) {
        if (isSessionStale(sessionAtStart) || !isLatest()) return;
        commit({ extensionFolderError: messageOf(err, '打开扩展文件夹失败') });
      }
    },

    async pickFolder() {
      if (isDisposed() || !open) return;
      const isLatest = pickRequests.begin();
      const sessionAtStart = session;
      commit({ pickError: null });
      try {
        const result = await api.pickFolder(snapshot.defaultDownloadDir || undefined);
        if (isSessionStale(sessionAtStart) || !isLatest()) return;
        if (!result.cancelled && result.path) edit({ defaultDownloadDir: result.path });
      } catch (err) {
        if (isSessionStale(sessionAtStart) || !isLatest()) return;
        commit({ pickError: messageOf(err, '打开原生文件夹选择器失败') });
      }
    },

    async testDeepSeek() {
      if (isDisposed() || !open) return;
      const isLatest = deepSeekRequests.begin();
      const sessionAtStart = session;
      const { apiKeyInput, baseUrl, model, clearSavedApiKey } = snapshot;
      commit({ deepSeekTestResult: null });
      let result: DeepSeekTestResponse;
      try {
        result = await api.testDeepSeek({ apiKey: apiKeyInput, baseUrl, model, clearApiKey: clearSavedApiKey });
      } catch (err) {
        result = { ok: false, message: messageOf(err, '连通性测试失败'), model, baseUrl, latencyMs: 0 };
      }
      if (isSessionStale(sessionAtStart) || !isLatest()) return;
      commit({ deepSeekTestResult: result });
    },

    async testCookies() {
      if (isDisposed() || !open) return;
      const isLatest = cookieRequests.begin();
      const sessionAtStart = session;
      const fields = snapshot;
      const ytDlpPath = fields.ytDlpPath.trim();
      commit({ cookieTestResult: null });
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
      commit({ cookieTestResult: result });
    },
  };

  return {
    api: draftApi,
    getSnapshot: () => snapshot,
    hydrateUntouched,
    dispose() {
      open = false;
      session = Symbol();
    },
  };
}
