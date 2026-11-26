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

export interface BrowserOption {
  value: SupportedBrowser;
  label: string;
}

export const SUPPORTED_BROWSER_OPTIONS: readonly BrowserOption[] = [
  { value: 'edge', label: 'Microsoft Edge' },
  { value: 'chrome', label: 'Google Chrome' },
  { value: 'firefox', label: 'Mozilla Firefox' },
  { value: 'brave', label: 'Brave' },
  { value: 'chromium', label: 'Chromium' },
  { value: 'opera', label: 'Opera' },
  { value: 'vivaldi', label: 'Vivaldi' },
] as const;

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

export interface CookieUploadRequest {
  fileName?: string;
  content: string;
}

export interface CookiesTestRequest {
  cookieSource?: CookieSource;
  ytDlpPath?: string;
}

export type CookieErrorKind =
  | 'browser_locked_or_encrypted'
  | 'browser_not_found'
  | 'cookies_file_missing'
  | 'cookies_invalid_or_expired'
  | 'yt_dlp_missing'
  | 'network_or_unknown';

export interface CookiesTestResponse {
  ok: boolean;
  mode: CookieSource['mode'];
  message: string;
  hint?: string;
  errorKind?: CookieErrorKind;
  detail?: string;
  latencyMs: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

export type SubtitleOrigin = 'manual' | 'auto';

export interface VideoQuality {
  height: number;
  label: string;
  fps: number | null;
  estimatedSizeBytes: number | null;
  estimatedSizeText: string | null;
}

export interface SubtitleTrack {
  id: string;
  languageCode: string;
  languageName: string;
  origin: SubtitleOrigin;
  isChinese: boolean;
}

export interface SourceVideo {
  videoId: string;
  canonicalUrl: string;
  originalUrl: string;
  strippedPlaylist: boolean;
  title: string;
  channel: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  durationText: string;
  qualities: VideoQuality[];
  defaultQualityHeight: number | null;
  subtitleTracks: SubtitleTrack[];
  defaultSubtitleTrackId: string | null;
}

export interface InspectVideoRequest {
  url: string;
}

export type InspectVideoResponse = SourceVideo;
