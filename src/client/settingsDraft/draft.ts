import type {
  CookieSource,
  CookiesTestResponse,
  DeepSeekTestResponse,
  PublicSettings,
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
  readonly deepSeekTestResult: DeepSeekTestResponse | null;
  readonly cookieTestResult: CookiesTestResponse | null;
  readonly showCookieMigrationNotice: boolean;
}

type SettingsDraftSaveOutcome =
  | { readonly saved: true; readonly environmentCheck: Promise<void> }
  | { readonly saved: false };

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
  testDeepSeek: () => Promise<void>;
  testCookies: () => Promise<void>;
}

export type SettingsDraftStore = Pick<
  AppStore,
  'getSnapshot' | 'subscribe' | 'saveSettings' | 'acknowledgeCookieMigrationNotice'
>;

export type SettingsDraftApi = Pick<
  BiReelApiClient,
  'pickFolder' | 'warmupFolderPicker' | 'testDeepSeek' | 'testCookies'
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

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function createSettingsDraft({ appStore, api }: SettingsDraftOptions): SettingsDraft {
  const listeners = new Set<() => void>();
  let snapshot: SettingsDraftSnapshot = {
    ...EMPTY_FIELDS,
    saveError: null,
    pickError: null,
    deepSeekTestResult: null,
    cookieTestResult: null,
    showCookieMigrationNotice: false,
  };
  const dirty = new Set<FieldName>();
  let started = false;
  let disposed = false;
  let editRevision = 0;
  let saveRevision = 0;
  let pickRevision = 0;
  let deepSeekRevision = 0;
  let cookieRevision = 0;
  let stopHydration: (() => void) | null = null;
  let stopNoticeWatch: (() => void) | null = null;
  let noticeSeen = false;

  const publish = (next: Partial<SettingsDraftSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const edit = (changes: Partial<SettingsDraftFields>, extra: Partial<SettingsDraftSnapshot> = {}) => {
    if (disposed) return;
    editRevision += 1;
    for (const field of FIELD_NAMES) if (field in changes) dirty.add(field);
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
      dirty.has(field) ? snapshot[field] : persisted[field];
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

  const resetFrom = (settings: PublicSettings) => {
    dirty.clear();
    publish(fieldsFrom(settings, snapshot));
  };

  const finishHydration = () => {
    stopHydration?.();
    stopHydration = null;
  };

  const tryHydrate = () => {
    const { settings } = appStore.getSnapshot();
    if (!settings) return;
    finishHydration();
    hydrateUntouched(settings);
  };

  watchMigrationNotice();
  if (!noticeSeen) stopNoticeWatch = appStore.subscribe(watchMigrationNotice);

  const initial = appStore.getSnapshot().settings;
  if (initial) {
    snapshot = { ...snapshot, ...fieldsFrom(initial, snapshot) };
  } else {
    stopHydration = appStore.subscribe(tryHydrate);
  }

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
      finishHydration();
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
      const fields = snapshot;
      publish({ saveError: null });
      const isCurrent = () => !disposed && saveRevision === revision && editRevision === editRevisionAtStart;
      try {
        const { settings, environmentCheck } = await appStore.saveSettings({
          defaultDownloadDir: fields.defaultDownloadDir.trim(),
          deepseek: {
            apiKey: fields.apiKeyInput,
            baseUrl: fields.baseUrl,
            model: fields.model,
            clearApiKey: fields.clearSavedApiKey,
          },
          binaries: { ytDlpPath: fields.ytDlpPath.trim(), ffmpegPath: fields.ffmpegPath.trim() },
          cookieSource: selectedCookieSource(fields),
        });
        if (!isCurrent()) return { saved: false };
        finishHydration();
        resetFrom(settings);
        return { saved: true, environmentCheck };
      } catch (err) {
        if (isCurrent()) publish({ saveError: messageOf(err, '保存设置失败') });
        return { saved: false };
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
