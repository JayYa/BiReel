import type { CookieSource, PublicSettings, SupportedBrowser } from '../../shared/types.js';
import type { AppStore } from '../appStore/index.js';

export interface SettingsDraftFields {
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
}

export type SettingsDraftSaveOutcome =
  | { readonly saved: true; readonly environmentCheck: Promise<void> }
  | { readonly saved: false };

export interface SettingsDraft {
  getSnapshot: () => SettingsDraftSnapshot;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
  setDefaultDownloadDir: (value: string) => void;
  setApiKeyInput: (value: string) => void;
  setClearSavedApiKey: (value: boolean) => void;
  setBaseUrl: (value: string) => void;
  setModel: (value: string) => void;
  setYtDlpPath: (value: string) => void;
  setFfmpegPath: (value: string) => void;
  setCookieMode: (mode: CookieSource['mode']) => void;
  setCookieBrowser: (browser: SupportedBrowser) => void;
  save: () => Promise<SettingsDraftSaveOutcome>;
  pickFolder: () => Promise<void>;
}

export interface SettingsDraftOptions {
  appStore: AppStore;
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

export function createSettingsDraft({ appStore }: SettingsDraftOptions): SettingsDraft {
  const listeners = new Set<() => void>();
  let snapshot: SettingsDraftSnapshot = { ...EMPTY_FIELDS, saveError: null, pickError: null };
  const dirty = new Set<FieldName>();
  let disposed = false;
  let editRevision = 0;
  let saveRevision = 0;
  let pickRevision = 0;
  let stopHydration: (() => void) | null = null;

  const publish = (next: Partial<SettingsDraftSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const edit = <K extends FieldName>(
    field: K,
    value: SettingsDraftFields[K],
    extra: Partial<SettingsDraftSnapshot> = {},
  ) => {
    if (disposed) return;
    editRevision += 1;
    dirty.add(field);
    const changes: Partial<SettingsDraftFields> = {};
    changes[field] = value;
    publish({ ...extra, ...changes, saveError: null });
  };

  const hydrateUntouched = (settings: PublicSettings) => {
    const persisted = fieldsFrom(settings, snapshot);
    const keep = <K extends FieldName>(field: K): SettingsDraftFields[K] =>
      dirty.has(field) ? snapshot[field] : persisted[field];
    publish({
      defaultDownloadDir: keep('defaultDownloadDir'),
      apiKeyInput: keep('apiKeyInput'),
      clearSavedApiKey: keep('clearSavedApiKey'),
      baseUrl: keep('baseUrl'),
      model: keep('model'),
      ytDlpPath: keep('ytDlpPath'),
      ffmpegPath: keep('ffmpegPath'),
      cookieMode: keep('cookieMode'),
      cookieBrowser: keep('cookieBrowser'),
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

    dispose() {
      if (disposed) return;
      disposed = true;
      finishHydration();
      listeners.clear();
    },

    setDefaultDownloadDir(value) {
      pickRevision += 1;
      edit('defaultDownloadDir', value, { pickError: null });
    },
    setApiKeyInput: (value) => edit('apiKeyInput', value),
    setClearSavedApiKey: (value) => edit('clearSavedApiKey', value),
    setBaseUrl: (value) => edit('baseUrl', value),
    setModel: (value) => edit('model', value),
    setYtDlpPath: (value) => edit('ytDlpPath', value),
    setFfmpegPath: (value) => edit('ffmpegPath', value),
    setCookieMode: (mode) => edit('cookieMode', mode),
    setCookieBrowser: (browser) => edit('cookieBrowser', browser),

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
        if (isCurrent()) {
          finishHydration();
          resetFrom(settings);
        }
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
        const result = await appStore.pickFolder(snapshot.defaultDownloadDir || undefined);
        if (disposed || pickRevision !== revision) return;
        if (!result.cancelled && result.path) edit('defaultDownloadDir', result.path);
      } catch (err) {
        if (disposed || pickRevision !== revision) return;
        publish({ pickError: messageOf(err, '打开原生文件夹选择器失败') });
      }
    },
  };
}
