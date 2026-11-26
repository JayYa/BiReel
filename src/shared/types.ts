export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';

export type SupportedBrowser =
  | 'edge'
  | 'chrome'
  | 'firefox'
  | 'brave'
  | 'chromium'
  | 'opera'
  | 'vivaldi';

export type CookieSource =
  | { mode: 'none' }
  | { mode: 'browser'; browser: SupportedBrowser }
  | { mode: 'file'; fileName: string; uploadedAt: string };

export interface DeepSeekConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface DeepSeekPublicConfig {
  hasApiKey: boolean;
  apiKeyMasked: string;
  baseUrl: string;
  model: string;
}

export interface BinaryPathsConfig {
  ytDlpPath: string;
  ffmpegPath: string;
}

export interface AppConfig {
  version: 1;
  defaultDownloadDir: string;
  deepseek: DeepSeekConfig;
  binaries: BinaryPathsConfig;
  cookieSource: CookieSource;
}

export interface PublicSettings {
  defaultDownloadDir: string;
  dataDir: string;
  deepseek: DeepSeekPublicConfig;
  binaries: BinaryPathsConfig;
  cookieSource: CookieSource;
}

export interface SettingsUpdateInput {
  defaultDownloadDir?: string;
  deepseek?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  };
  binaries?: {
    ytDlpPath?: string;
    ffmpegPath?: string;
  };
  cookieSource?: CookieSource;
}

export interface BinaryHealth {
  available: boolean;
  version: string | null;
  resolvedPath: string;
  customPath: string;
  installCommand: string;
  installHint: string;
  error?: string;
}

export interface HealthResponse {
  status: 'ready' | 'missing_dependencies';
  ytDlp: BinaryHealth;
  ffmpeg: BinaryHealth;
}

export interface PickFolderResponse {
  cancelled: boolean;
  path: string | null;
}

export interface DeepSeekTestRequest {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface DeepSeekTestResponse {
  ok: boolean;
  message: string;
  model: string;
  baseUrl: string;
  latencyMs: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}
