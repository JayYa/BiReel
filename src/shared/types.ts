export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';

export const SUPPORTED_BROWSERS = ['firefox'] as const;

export type SupportedBrowser = (typeof SUPPORTED_BROWSERS)[number];

export interface BrowserOption {
  value: SupportedBrowser;
  label: string;
}

export const SUPPORTED_BROWSER_OPTIONS: readonly BrowserOption[] = [
  { value: 'firefox', label: 'Mozilla Firefox' },
] as const;

export function getBrowserLabel(browser: SupportedBrowser): string {
  return SUPPORTED_BROWSER_OPTIONS.find((item) => item.value === browser)?.label ?? browser;
}

export const BROWSERLESS_COOKIE_MODES = ['none', 'extension'] as const;

export const COOKIE_MODES = [...BROWSERLESS_COOKIE_MODES, 'browser'] as const;

export type CookieSource =
  | { mode: (typeof BROWSERLESS_COOKIE_MODES)[number] }
  | { mode: 'browser'; browser: SupportedBrowser };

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
  cookieMigrationNotice: boolean;
}

export interface SyncedCookiesStatus {
  syncedAt: string;
  cookieCount: number;
}

export interface PublicSettings {
  defaultDownloadDir: string;
  dataDir: string;
  deepseek: DeepSeekPublicConfig;
  translationConfigured: boolean;
  binaries: BinaryPathsConfig;
  cookieSource: CookieSource;
  syncedCookies: SyncedCookiesStatus | null;
  cookieMigrationNotice: boolean;
}

export interface DeepSeekDraft {
  apiKey: string;
  baseUrl: string;
  model: string;
  clearApiKey: boolean;
}

export interface SettingsUpdateInput {
  defaultDownloadDir?: string;
  deepseek?: Partial<DeepSeekDraft>;
  binaries?: {
    ytDlpPath?: string;
    ffmpegPath?: string;
  };
  cookieSource?: CookieSource;
}

export const HOST_PLATFORM_NAMES = ['win32', 'darwin', 'linux'] as const;

export type HostPlatformName = (typeof HOST_PLATFORM_NAMES)[number];

export const MANAGED_BINARY_NAMES = ['yt-dlp', 'ffmpeg'] as const;

export type ManagedBinaryName = (typeof MANAGED_BINARY_NAMES)[number];

export const TOOL_INSTALL_SOURCE_KINDS = [
  'winget',
  'scoop',
  'chocolatey',
  'homebrew',
  'macports',
  'pipx',
  'uv',
  'pip',
  'snap',
  'system',
  'unknown',
] as const;

export type ToolInstallSourceKind = (typeof TOOL_INSTALL_SOURCE_KINDS)[number];

export interface ToolInstallSource {
  kind: ToolInstallSourceKind;
  label: string;
}

export interface ToolCheck {
  available: boolean;
  version: string | null;
  resolvedPath: string;
  customPath: string;
  installSource: ToolInstallSource | null;
  installCommand: string | null;
  installInstruction: string;
  installHint: string;
  outdated: boolean;
  versionBaseline: ToolVersionBaseline | null;
  canAutoUpdate: boolean;
  upgradeCommand: string | null;
  upgradeInstruction: string;
  upgradeNote: string;
  error?: string;
}

export const TOOL_UPDATE_STATUSES = ['running', 'succeeded', 'failed', 'cancelled'] as const;

export type ToolUpdateStatus = (typeof TOOL_UPDATE_STATUSES)[number];

export interface ToolUpdateSnapshot {
  id: string;
  tool: ManagedBinaryName;
  installSource: ToolInstallSource;
  status: ToolUpdateStatus;
  commandDisplay: string;
  output: string;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ToolUpdateStateResponse {
  update: ToolUpdateSnapshot | null;
}

export type ToolVersionBaseline =
  | { kind: 'minimum'; version: string }
  | { kind: 'latest'; version: string | null; isEstimate: boolean };

export const ENVIRONMENT_CHECK_STATUSES = [
  'ready',
  'translation_unconfigured',
  'tools_outdated',
  'tools_missing',
] as const;

export type EnvironmentCheckStatus = (typeof ENVIRONMENT_CHECK_STATUSES)[number];

export interface TranslationCheck {
  configured: boolean;
  model: string;
}

export interface EnvironmentCheckResult {
  status: EnvironmentCheckStatus;
  platform: HostPlatformName;
  ytDlp: ToolCheck;
  ffmpeg: ToolCheck & { assFilter: boolean };
  deepseek: TranslationCheck;
}

export interface PickFolderResponse {
  cancelled: boolean;
  path: string | null;
}

export type DeepSeekTestRequest = DeepSeekDraft;

export interface DeepSeekTestResponse {
  ok: boolean;
  message: string;
  model: string;
  baseUrl: string;
  latencyMs: number;
}

export interface CookiesTestRequest {
  cookieSource?: CookieSource;
  ytDlpPath?: string;
}

export type CookiesTestResponse =
  | { ok: true; mode: CookieSource['mode']; message: string; latencyMs: number }
  | { ok: false; mode: CookieSource['mode']; failure: YtDlpFailure; latencyMs: number };

export const YT_DLP_FAILURE_KINDS = [
  'yt_dlp_missing',
  'synced_cookies_missing',
  'login_required',
  'browser_locked_or_encrypted',
  'browser_not_found',
  'video_unavailable',
  'ffmpeg_missing',
  'js_challenge_unsolved',
  'unknown',
] as const;

export type YtDlpFailureKind = (typeof YT_DLP_FAILURE_KINDS)[number];

export interface YtDlpFailure {
  kind: YtDlpFailureKind;
  message: string;
  hint?: string;
  detail?: string;
}

export interface ApiErrorResponse<Code extends string = string> {
  error: string;
  code: Code;
  failure?: YtDlpFailure;
}

export const SUBTITLE_ORIGINS = ['manual', 'auto'] as const;

export type SubtitleOrigin = (typeof SUBTITLE_ORIGINS)[number];

export const VIDEO_ORIENTATIONS = ['landscape', 'portrait'] as const;

export type VideoOrientation = (typeof VIDEO_ORIENTATIONS)[number];

export interface VideoQuality {
  height: number;
  orientation: VideoOrientation;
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

export const JOB_STATUSES = [
  'queued_inspection',
  'inspecting',
  'inspected',
  'inspection_failed',
  'queued_download',
  'downloading',
  'queued_export',
  'exporting',
  'export_failed',
  'queued_translation',
  'translating',
  'completed',
  'download_failed',
  'translation_failed',
  'cancelled',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export type JobExportProgress = Pick<JobDownloadProgress, 'percent' | 'speedText' | 'etaText'>;

export interface JobDownloadProgress {
  percent: number | null;
  speedText: string | null;
  totalSizeText: string | null;
  downloadedText: string | null;
  etaText: string | null;
}

export const TRANSLATION_PHASES = ['preAnalyzing', 'translating'] as const;

export type TranslationPhase = (typeof TRANSLATION_PHASES)[number];

export interface JobTranslationProgress {
  phase: TranslationPhase;
  completedCues: number;
  totalCues: number;
}

export interface JobOutputFiles {
  videoFolder: string;
  baseFileName: string;
  videoFilePath: string | null;
  chineseSubtitlePath: string | null;
  sourceSubtitlePath: string | null;
  exportVideoPath: string | null;
  bilingualSubtitlePath: string | null;
}

export interface Job {
  originalUrl?: string;
  sourceVideo?: SourceVideo;
  inspectionFailure?: YtDlpFailure;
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
  orientation: VideoOrientation;
  subtitleTrack: SubtitleTrack | null;
  status: JobStatus;
  downloadProgress: JobDownloadProgress;
  exportProgress: JobExportProgress | null;
  translationProgress: JobTranslationProgress | null;
  output: JobOutputFiles;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  revision: number;
}

export interface CreateJobRequest {
  url: string;
}
export interface StartDownloadRequest {
  qualityHeight: number;
  subtitleTrackId: string | null;
}
export interface DownloadSelection {
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
}

export interface JobsListResponse {
  jobs: Job[];
  revision: number;
}

export interface OpenVideoFolderResponse {
  ok: true;
  folderPath: string;
}

export interface OpenCompanionExtensionFolderResponse {
  ok: true;
  folderPath: string;
}

export interface DeleteJobResponse {
  ok: true;
  jobId: string;
  deletedFiles: boolean;
}

export type JobSseEvent =
  | { type: 'snapshot'; jobs: Job[]; revision: number }
  | { type: 'job_updated'; job: Job }
  | { type: 'job_deleted'; jobId: string };

export type ToolUpdateSseEvent = { type: 'tool_update'; update: ToolUpdateSnapshot | null };

export type AppSseEvent = JobSseEvent | ToolUpdateSseEvent;
