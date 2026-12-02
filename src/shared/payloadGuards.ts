import {
  arrayOf,
  isBoolean,
  isNumber,
  isString,
  literal,
  nullable,
  objectOf,
  oneOf,
  optional,
  type Guard,
} from './guards.js';
import type {
  BinaryHealth,
  BinaryPathsConfig,
  CookieSource,
  CookiesTestResponse,
  DeepSeekPublicConfig,
  DeepSeekTestResponse,
  DeleteJobResponse,
  FolderPickerHealth,
  HealthResponse,
  Job,
  JobDownloadProgress,
  JobOutputFiles,
  JobSseEvent,
  JobsListResponse,
  JobTranslationProgress,
  OpenCompanionExtensionFolderResponse,
  OpenVideoFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SourceVideo,
  SubtitleTrack,
  SyncedCookiesStatus,
  VideoQuality,
  YtDlpFailure,
} from './types.js';

const isCookieMode = literal('none', 'extension', 'browser');

export const isCookieSource = oneOf<CookieSource>(
  objectOf<{ mode: 'none' }>({ mode: literal('none') }),
  objectOf<{ mode: 'extension' }>({ mode: literal('extension') }),
  objectOf<{ mode: 'browser'; browser: 'firefox' }>({ mode: literal('browser'), browser: literal('firefox') }),
);

export const isYtDlpFailure = objectOf<YtDlpFailure>({
  kind: literal(
    'yt_dlp_missing',
    'synced_cookies_missing',
    'login_required',
    'browser_locked_or_encrypted',
    'browser_not_found',
    'video_unavailable',
    'ffmpeg_missing',
    'js_challenge_unsolved',
    'unknown',
  ),
  message: isString,
  hint: optional(isString),
  detail: optional(isString),
});

const isBinaryHealth = objectOf<BinaryHealth>({
  available: isBoolean,
  version: nullable(isString),
  resolvedPath: isString,
  customPath: isString,
  installCommand: nullable(isString),
  installInstruction: isString,
  installHint: isString,
  error: optional(isString),
});

export const isHealthResponse = objectOf<HealthResponse>({
  status: literal('ready', 'missing_dependencies'),
  platform: literal('win32', 'darwin', 'linux'),
  ytDlp: isBinaryHealth,
  ffmpeg: isBinaryHealth,
  folderPicker: objectOf<FolderPickerHealth>({
    available: isBoolean,
    tool: nullable(literal('powershell', 'osascript', 'zenity', 'kdialog')),
  }),
});

export const isPublicSettings = objectOf<PublicSettings>({
  defaultDownloadDir: isString,
  dataDir: isString,
  deepseek: objectOf<DeepSeekPublicConfig>({
    hasApiKey: isBoolean,
    apiKeyMasked: isString,
    baseUrl: isString,
    model: isString,
  }),
  binaries: objectOf<BinaryPathsConfig>({ ytDlpPath: isString, ffmpegPath: isString }),
  cookieSource: isCookieSource,
  syncedCookies: nullable(objectOf<SyncedCookiesStatus>({ syncedAt: isString, cookieCount: isNumber })),
  cookieMigrationNotice: isBoolean,
});

export const isPickFolderResponse = objectOf<PickFolderResponse>({
  cancelled: isBoolean,
  path: nullable(isString),
});

export const isDeepSeekTestResponse = objectOf<DeepSeekTestResponse>({
  ok: isBoolean,
  message: isString,
  model: isString,
  baseUrl: isString,
  latencyMs: isNumber,
});

export const isCookiesTestResponse = oneOf<CookiesTestResponse>(
  objectOf<Extract<CookiesTestResponse, { ok: true }>>({
    ok: literal(true),
    mode: isCookieMode,
    message: isString,
    latencyMs: isNumber,
  }),
  objectOf<Extract<CookiesTestResponse, { ok: false }>>({
    ok: literal(false),
    mode: isCookieMode,
    failure: isYtDlpFailure,
    latencyMs: isNumber,
  }),
);

export const isSubtitleTrack = objectOf<SubtitleTrack>({
  id: isString,
  languageCode: isString,
  languageName: isString,
  origin: literal('manual', 'auto'),
  isChinese: isBoolean,
});

export const isSourceVideo = objectOf<SourceVideo>({
  videoId: isString,
  canonicalUrl: isString,
  originalUrl: isString,
  strippedPlaylist: isBoolean,
  title: isString,
  channel: nullable(isString),
  thumbnailUrl: nullable(isString),
  durationSeconds: nullable(isNumber),
  durationText: isString,
  qualities: arrayOf(
    objectOf<VideoQuality>({
      height: isNumber,
      label: isString,
      fps: nullable(isNumber),
      estimatedSizeBytes: nullable(isNumber),
      estimatedSizeText: nullable(isString),
    }),
  ),
  defaultQualityHeight: nullable(isNumber),
  subtitleTracks: arrayOf(isSubtitleTrack),
  defaultSubtitleTrackId: nullable(isString),
});

export const isJob = objectOf<Job>({
  id: isString,
  videoId: isString,
  canonicalUrl: isString,
  title: isString,
  channel: nullable(isString),
  thumbnailUrl: nullable(isString),
  durationSeconds: nullable(isNumber),
  durationText: isString,
  qualityHeight: isNumber,
  qualityLabel: isString,
  subtitleTrack: nullable(isSubtitleTrack),
  status: literal(
    'queued_download',
    'downloading',
    'queued_translation',
    'translating',
    'completed',
    'download_failed',
    'translation_failed',
    'cancelled',
  ),
  downloadProgress: objectOf<JobDownloadProgress>({
    percent: nullable(isNumber),
    speedText: nullable(isString),
    totalSizeText: nullable(isString),
    downloadedText: nullable(isString),
    etaText: nullable(isString),
  }),
  translationProgress: nullable(
    objectOf<JobTranslationProgress>({ completedCues: isNumber, totalCues: isNumber }),
  ),
  output: objectOf<JobOutputFiles>({
    videoFolder: isString,
    baseFileName: isString,
    videoFilePath: nullable(isString),
    chineseSubtitlePath: nullable(isString),
    sourceSubtitlePath: nullable(isString),
    bilingualSubtitlePath: nullable(isString),
  }),
  errorMessage: nullable(isString),
  createdAt: isString,
  updatedAt: isString,
  completedAt: nullable(isString),
  revision: isNumber,
});

export const isJobsListResponse = objectOf<JobsListResponse>({
  jobs: arrayOf(isJob),
  revision: isNumber,
});

export const isJobSseEvent: Guard<JobSseEvent> = oneOf<JobSseEvent>(
  objectOf<Extract<JobSseEvent, { type: 'snapshot' }>>({
    type: literal('snapshot'),
    jobs: arrayOf(isJob),
    revision: isNumber,
  }),
  objectOf<Extract<JobSseEvent, { type: 'job_updated' }>>({ type: literal('job_updated'), job: isJob }),
  objectOf<Extract<JobSseEvent, { type: 'job_deleted' }>>({ type: literal('job_deleted'), jobId: isString }),
);

const isFolderOpened = objectOf<OpenVideoFolderResponse>({ ok: literal(true), folderPath: isString });

export const isOpenVideoFolderResponse: Guard<OpenVideoFolderResponse> = isFolderOpened;

export const isOpenCompanionExtensionFolderResponse: Guard<OpenCompanionExtensionFolderResponse> =
  isFolderOpened;

export const isDeleteJobResponse = objectOf<DeleteJobResponse>({
  ok: literal(true),
  jobId: isString,
  deletedFiles: isBoolean,
});
