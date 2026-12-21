import type {
  CookieSource,
  CookiesTestResponse,
  DeepSeekTestResponse,
  PublicSettings,
  SettingsUpdateInput,
  SupportedBrowser,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import type { AppStore } from '../appStore/index.js';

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

type SettingsDraftSaveOutcome = { readonly saved: true } | { readonly saved: false; readonly detachedError?: string };

export interface SettingsDraft {
  getSnapshot: () => SettingsDraftSnapshot;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  dispose: () => void;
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

export type SettingsDraftStore = Pick<
  AppStore,
  'getSnapshot' | 'subscribe' | 'saveSettings' | 'acknowledgeCookieMigrationNotice'
>;

export type SettingsDraftApi = Pick<
  BiReelApiClient,
  'pickFolder' | 'warmupFolderPicker' | 'testDeepSeek' | 'testCookies' | 'openCompanionExtensionFolder'
>;

export interface SettingsDraftOptions {
  appStore: SettingsDraftStore;
  api: SettingsDraftApi;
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

export function createSettingsDraft({ appStore, api }: SettingsDraftOptions): SettingsDraft {
  const listeners = new Set<() => void>();
  let snapshot: SettingsDraftSnapshot = {
    ...EMPTY_FIELDS,
    saveError: null,
    pickError: null,
    extensionFolderError: null,
    deepSeekTestResult: null,
    cookieTestResult: null,
    showCookieMigrationNotice: false,
  };
  const dirty = new Map<FieldName, number>();
  let started = false;
  let disposed = false;
  let editRevision = 0;
  let saveRevision = 0;
  let pickRevision = 0;
  let extensionFolderRevision = 0;
  let deepSeekRevision = 0;
  let cookieRevision = 0;
  let stopNoticeWatch: (() => void) | null = null;
  let noticeSeen = false;

  const publish = (next: Partial<SettingsDraftSnapshot>) => {
    if (disposed) return;
    const modeChanged = next.cookieMode !== undefined && next.cookieMode !== snapshot.cookieMode;
    if (modeChanged) extensionFolderRevision += 1;
    snapshot = { ...snapshot, ...next, ...(modeChanged ? { extensionFolderError: null } : {}) };
    for (const listener of listeners) listener();
  };

  const edit = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (disposed) return;
    editRevision += 1;
    for (const field of FIELD_NAMES) if (field in changes) dirty.set(fieldGroup(field), editRevision);
    publish({ ...extra, ...changes, saveError: null });
  };

  const editDeepSeek = (changes: Partial<SettingsDraftFields>) => {
    deepSeekRevision += 1;
    edit(changes, { deepSeekTestResult: null });
  };

  const editCookieSource = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    cookieRevision += 1;
    edit(changes, { ...extra, cookieTestResult: null });
  };

  const watchMigrationNotice = () => {
    if (noticeSeen || !appStore.getSnapshot().settings?.cookieMigrationNotice) return;
    noticeSeen = true;
    stopNoticeWatch?.();
    stopNoticeWatch = null;
    publish({ showCookieMigrationNotice: true });
    appStore.acknowledgeCookieMigrationNotice().catch(() => undefined);
  };

  const hydrateUntouched = (settings: PublicSettings) => {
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
    publish({
      ...next,
      ...(deepSeekChanged ? { deepSeekTestResult: null } : {}),
      ...(cookieChanged ? { cookieTestResult: null } : {}),
    });
  };

  let lastSettings: PublicSettings | null = null;
  const syncSettings = () => {
    const { settings } = appStore.getSnapshot();
    if (!settings || settings === lastSettings) return;
    lastSettings = settings;
    hydrateUntouched(settings);
  };

  const unsubscribe = appStore.subscribe(syncSettings);
  syncSettings();
  watchMigrationNotice();
  if (!noticeSeen) stopNoticeWatch = appStore.subscribe(watchMigrationNotice);

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start() {
      if (started || disposed) return;
      started = true;
      void api.warmupFolderPicker().catch(() => {});
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      stopNoticeWatch?.();
      stopNoticeWatch = null;
      listeners.clear();
    },

    setDefaultDownloadDir(value) {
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
      if (disposed) return { saved: false };
      saveRevision += 1;
      const revision = saveRevision;
      const editRevisionAtStart = editRevision;
      const patch = settingsPatch(snapshot, dirty);
      publish({ saveError: null });
      const isCurrent = () => !disposed && saveRevision === revision && editRevision === editRevisionAtStart;
      try {
        const settings = await appStore.saveSettings(patch);
        if (disposed) return { saved: false };
        for (const [field, editedAt] of dirty) {
          if (editedAt <= editRevisionAtStart) dirty.delete(field);
        }
        hydrateUntouched(appStore.getSnapshot().settings ?? settings);
        return { saved: isCurrent() };
      } catch (err) {
        if (revision !== saveRevision || (err instanceof DOMException && err.name === 'AbortError'))
          return { saved: false };
        const message = messageOf(err, '保存设置失败') || '保存设置失败';
        if (disposed) return { saved: false, detachedError: message };
        publish({ saveError: message });
        return { saved: false };
      }
    },

    async openCompanionExtensionFolder() {
      if (disposed) return;
      extensionFolderRevision += 1;
      const revision = extensionFolderRevision;
      publish({ extensionFolderError: null });
      try {
        await api.openCompanionExtensionFolder();
      } catch (err) {
        if (disposed || revision !== extensionFolderRevision) return;
        publish({ extensionFolderError: messageOf(err, '打开扩展文件夹失败') });
      }
    },
    async pickFolder() {
      if (disposed) return;
      pickRevision += 1;
      const revision = pickRevision;
      publish({ pickError: null });
      try {
        const result = await api.pickFolder(snapshot.defaultDownloadDir || undefined);
        if (disposed || pickRevision !== revision) return;
        if (!result.cancelled && result.path) edit({ defaultDownloadDir: result.path });
      } catch (err) {
        if (disposed || pickRevision !== revision) return;
        publish({ pickError: messageOf(err, '打开原生文件夹选择器失败') });
      }
    },

    async testDeepSeek() {
      if (disposed) return;
      deepSeekRevision += 1;
      const revision = deepSeekRevision;
      const { apiKeyInput, baseUrl, model, clearSavedApiKey } = snapshot;
      publish({ deepSeekTestResult: null });
      let result: DeepSeekTestResponse;
      try {
        result = await api.testDeepSeek({ apiKey: apiKeyInput, baseUrl, model, clearApiKey: clearSavedApiKey });
      } catch (err) {
        result = { ok: false, message: messageOf(err, '连通性测试失败'), model, baseUrl, latencyMs: 0 };
      }
      if (disposed || deepSeekRevision !== revision) return;
      publish({ deepSeekTestResult: result });
    },

    async testCookies() {
      if (disposed) return;
      cookieRevision += 1;
      const revision = cookieRevision;
      const fields = snapshot;
      const ytDlpPath = fields.ytDlpPath.trim();
      publish({ cookieTestResult: null });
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
      if (disposed || cookieRevision !== revision) return;
      publish({ cookieTestResult: result });
    },
  };
}
