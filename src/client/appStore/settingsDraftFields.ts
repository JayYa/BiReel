import type {
  CookieSource,
  CookiesTestResponse,
  DeepSeekTestResponse,
  PublicSettings,
  SettingsUpdateInput,
  SupportedBrowser,
} from '../../shared/types.js';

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

export type FieldName = keyof SettingsDraftFields;

export interface SettingsDraftSnapshot extends SettingsDraftFields {
  readonly saveError: string | null;
  readonly pickError: string | null;
  readonly extensionFolderError: string | null;
  readonly deepSeekTestResult: DeepSeekTestResponse | null;
  readonly cookieTestResult: CookiesTestResponse | null;
  readonly showCookieMigrationNotice: boolean;
}

export const EMPTY_FIELDS: SettingsDraftFields = {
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

export const EMPTY_TRANSIENT = {
  saveError: null,
  pickError: null,
  extensionFolderError: null,
  deepSeekTestResult: null,
  cookieTestResult: null,
  showCookieMigrationNotice: false,
} as const;

export const INITIAL_SETTINGS_DRAFT_SNAPSHOT: SettingsDraftSnapshot = {
  ...EMPTY_FIELDS,
  ...EMPTY_TRANSIENT,
};

export const FIELD_NAMES: readonly FieldName[] = [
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

export function fieldGroup(field: FieldName): FieldName {
  if (field === 'cookieBrowser') return 'cookieMode';
  if (field === 'clearSavedApiKey') return 'apiKeyInput';
  return field;
}

export function fieldsFrom(settings: PublicSettings, current: SettingsDraftFields): SettingsDraftFields {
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

export function selectedCookieSource({ cookieMode, cookieBrowser }: SettingsDraftFields): CookieSource {
  if (cookieMode === 'browser') return { mode: 'browser', browser: cookieBrowser };
  if (cookieMode === 'extension') return { mode: 'extension' };
  return { mode: 'none' };
}

export function settingsPatch(fields: SettingsDraftFields, dirty: ReadonlyMap<FieldName, number>): SettingsUpdateInput {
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

export function mergeUntouchedFields(
  settings: PublicSettings,
  current: SettingsDraftFields,
  dirty: ReadonlyMap<FieldName, number>,
): {
  readonly fields: SettingsDraftFields;
  readonly deepSeekChanged: boolean;
  readonly cookieChanged: boolean;
} {
  const persisted = fieldsFrom(settings, current);
  const keep = <K extends FieldName>(field: K): SettingsDraftFields[K] =>
    dirty.has(fieldGroup(field)) ? current[field] : persisted[field];
  const fields: SettingsDraftFields = {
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
    fields.apiKeyInput !== current.apiKeyInput ||
    fields.clearSavedApiKey !== current.clearSavedApiKey ||
    fields.baseUrl !== current.baseUrl ||
    fields.model !== current.model;
  const cookieChanged =
    fields.cookieMode !== current.cookieMode ||
    fields.cookieBrowser !== current.cookieBrowser ||
    fields.ytDlpPath !== current.ytDlpPath;
  return { fields, deepSeekChanged, cookieChanged };
}
