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

/** Desktop platforms BiReel treats as first-class. Other POSIX systems are treated as `linux`. */
export type HostPlatformName = 'win32' | 'darwin' | 'linux';

/** External binaries BiReel locates and probes. */
export type ManagedBinaryName = 'yt-dlp' | 'ffmpeg';

export interface BinaryHealth {
  available: boolean;
  version: string | null;
  resolvedPath: string;
  customPath: string;
  /** Copyable install command; null when no single command fits (e.g. ffmpeg on Linux). */
  installCommand: string | null;
  /** Short install instruction phrase, used in the startup console summary. */
  installInstruction: string;
  /** Full install hint shown in the settings page. */
  installHint: string;
  error?: string;
}

/** Shown when no native folder picker exists on the host (Linux without zenity/kdialog). */
export const FOLDER_PICKER_UNAVAILABLE_MESSAGE =
  '未检测到系统文件夹选择器（Linux 需安装 zenity 或 kdialog），请手动输入路径';

export interface FolderPickerHealth {
  available: boolean;
  tool: 'powershell' | 'osascript' | 'zenity' | 'kdialog' | null;
}

export interface HealthResponse {
  status: 'ready' | 'missing_dependencies';
  /** Host platform the server runs on. */
  platform: HostPlatformName;
  ytDlp: BinaryHealth;
  ffmpeg: BinaryHealth;
  folderPicker: FolderPickerHealth;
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

export type JobStatus =
  | 'queued_download'
  | 'downloading'
  | 'queued_translation'
  | 'translating'
  | 'completed'
  | 'download_failed'
  | 'translation_failed'
  | 'cancelled';

export interface JobDownloadProgress {
  percent: number | null;
  speedText: string | null;
  totalSizeText: string | null;
  downloadedText: string | null;
  etaText: string | null;
}

export interface JobTranslationProgress {
  completedCues: number;
  totalCues: number;
}

export interface JobOutputFiles {
  videoFolder: string;
  baseFileName: string;
  videoFilePath: string | null;
  chineseSubtitlePath: string | null;
  sourceSubtitlePath: string | null;
  bilingualSubtitlePath: string | null;
}

export interface Job {
  id: string;
  videoId: string;
  canonicalUrl: string;
  title: string;
  channel: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  durationText: string;
  qualityHeight: number;
  qualityLabel: string;
  subtitleTrack: SubtitleTrack | null;
  status: JobStatus;
  downloadProgress: JobDownloadProgress;
  translationProgress: JobTranslationProgress | null;
  output: JobOutputFiles;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateJobRequest {
  video: SourceVideo;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
}

export interface JobsListResponse {
  jobs: Job[];
}

export interface OpenJobFolderResponse {
  ok: true;
  folderPath: string;
}

export interface DeleteJobResponse {
  ok: true;
  jobId: string;
  deletedFiles: boolean;
}

export type JobSseEvent =
  | { type: 'snapshot'; jobs: Job[] }
  | { type: 'job_updated'; job: Job }
  | { type: 'job_deleted'; jobId: string };
