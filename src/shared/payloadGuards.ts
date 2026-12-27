import {
  allOf,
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
import {
  BROWSERLESS_COOKIE_MODES,
  COOKIE_MODES,
  ENVIRONMENT_CHECK_STATUSES,
  HOST_PLATFORM_NAMES,
  JOB_STATUSES,
  MANAGED_BINARY_NAMES,
  TOOL_INSTALL_SOURCE_KINDS,
  TOOL_UPDATE_STATUSES,
  TRANSLATION_PHASES,
  SUBTITLE_ORIGINS,
  VIDEO_ORIENTATIONS,
  SUPPORTED_BROWSERS,
  YT_DLP_FAILURE_KINDS,
  type ApiErrorResponse,
  type AppSseEvent,
  type ToolCheck,
  type ToolInstallSource,
  type ToolUpdateSnapshot,
  type ToolUpdateSseEvent,
  type ToolUpdateStateResponse,
  type BinaryPathsConfig,
  type CookieSource,
  type CookiesTestResponse,
  type DeepSeekPublicConfig,
  type DeepSeekTestResponse,
  type DeleteJobResponse,
  type TranslationCheck,
  type EnvironmentCheckResult,
  type Job,
  type JobDownloadProgress,
  type JobOutputFiles,
  type JobSseEvent,
  type JobsListResponse,
  type JobTranslationProgress,
  type OpenCompanionExtensionFolderResponse,
  type OpenVideoFolderResponse,
  type PickFolderResponse,
  type PublicSettings,
  type SourceVideo,
  type SubtitleTrack,
  type SyncedCookiesStatus,
  type ToolVersionBaseline,
  type VideoQuality,
  type YtDlpFailure,
} from './types.js';

const isCookieMode = literal(...COOKIE_MODES);

const isVideoOrientation = literal(...VIDEO_ORIENTATIONS);

export const isCookieSource = oneOf<CookieSource>(
  objectOf<Exclude<CookieSource, { mode: 'browser' }>>({ mode: literal(...BROWSERLESS_COOKIE_MODES) }),
  objectOf<Extract<CookieSource, { mode: 'browser' }>>({
    mode: literal('browser'),
    browser: literal(...SUPPORTED_BROWSERS),
  }),
);

export const isYtDlpFailure = objectOf<YtDlpFailure>({
  kind: literal(...YT_DLP_FAILURE_KINDS),
  message: isString,
  hint: optional(isString),
  detail: optional(isString),
});

export const isApiErrorResponse = objectOf<ApiErrorResponse>({
  error: isString,
  code: isString,
  failure: optional(isYtDlpFailure),
});

const isToolInstallSource = objectOf<ToolInstallSource>({
  kind: literal(...TOOL_INSTALL_SOURCE_KINDS),
  label: isString,
});

const isToolCheck = objectOf<ToolCheck>({
  available: isBoolean,
  version: nullable(isString),
  resolvedPath: isString,
  customPath: isString,
  installSource: nullable(isToolInstallSource),
  installCommand: nullable(isString),
  installInstruction: isString,
  installHint: isString,
  outdated: isBoolean,
  versionBaseline: nullable(
    oneOf<ToolVersionBaseline>(
      objectOf<Extract<ToolVersionBaseline, { kind: 'minimum' }>>({ kind: literal('minimum'), version: isString }),
      objectOf<Extract<ToolVersionBaseline, { kind: 'latest' }>>({
        kind: literal('latest'),
        version: nullable(isString),
        isEstimate: isBoolean,
      }),
    ),
  ),
  canAutoUpdate: isBoolean,
  upgradeCommand: nullable(isString),
  upgradeInstruction: isString,
  upgradeNote: isString,
  error: optional(isString),
});

export const isToolUpdateSnapshot = objectOf<ToolUpdateSnapshot>({
  id: isString,
  tool: literal(...MANAGED_BINARY_NAMES),
  installSource: isToolInstallSource,
  status: literal(...TOOL_UPDATE_STATUSES),
  commandDisplay: isString,
  output: isString,
  errorMessage: nullable(isString),
  startedAt: isString,
  finishedAt: nullable(isString),
});

export const isToolUpdateStateResponse = objectOf<ToolUpdateStateResponse>({
  update: nullable(isToolUpdateSnapshot),
});

export const isEnvironmentCheckResult = objectOf<EnvironmentCheckResult>({
  status: literal(...ENVIRONMENT_CHECK_STATUSES),
  platform: literal(...HOST_PLATFORM_NAMES),
  ytDlp: isToolCheck,
  ffmpeg: (value): value is EnvironmentCheckResult['ffmpeg'] =>
    isToolCheck(value) && 'assFilter' in value && isBoolean(value.assFilter),
  deepseek: objectOf<TranslationCheck>({ configured: isBoolean, model: isString }),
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
  translationConfigured: isBoolean,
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
  origin: literal(...SUBTITLE_ORIGINS),
  isChinese: isBoolean,
});

type SourceVideoIdentity = Pick<SourceVideo, 'videoId' | 'canonicalUrl' | 'title'>;

export const isSourceVideoDetails = objectOf<Omit<SourceVideo, keyof SourceVideoIdentity>>({
  originalUrl: isString,
  strippedPlaylist: isBoolean,
  channel: nullable(isString),
  thumbnailUrl: nullable(isString),
  durationSeconds: nullable(isNumber),
  durationText: isString,
  qualities: arrayOf(
    objectOf<VideoQuality>({
      height: isNumber,
      orientation: isVideoOrientation,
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

export const isSourceVideo: Guard<SourceVideo> = allOf(
  objectOf<SourceVideoIdentity>({ videoId: isString, canonicalUrl: isString, title: isString }),
  isSourceVideoDetails,
);

export const isJob = objectOf<Job>({
  originalUrl: optional(isString),
  sourceVideo: optional(isSourceVideo),
  inspectionFailure: optional(isYtDlpFailure),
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
  orientation: isVideoOrientation,
  subtitleTrack: nullable(isSubtitleTrack),
  status: literal(...JOB_STATUSES),
  downloadProgress: objectOf<JobDownloadProgress>({
    percent: nullable(isNumber),
    speedText: nullable(isString),
    totalSizeText: nullable(isString),
    downloadedText: nullable(isString),
    etaText: nullable(isString),
  }),
  exportProgress: nullable(
    objectOf<NonNullable<Job['exportProgress']>>({
      percent: nullable(isNumber),
      speedText: nullable(isString),
      etaText: nullable(isString),
    }),
  ),
  translationProgress: nullable(
    objectOf<JobTranslationProgress>({
      phase: literal(...TRANSLATION_PHASES),
      completedCues: isNumber,
      totalCues: isNumber,
    }),
  ),
  output: objectOf<JobOutputFiles>({
    videoFolder: isString,
    baseFileName: isString,
    videoFilePath: nullable(isString),
    chineseSubtitlePath: nullable(isString),
    sourceSubtitlePath: nullable(isString),
    exportVideoPath: nullable(isString),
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

export const isToolUpdateSseEvent = objectOf<ToolUpdateSseEvent>({
  type: literal('tool_update'),
  update: nullable(isToolUpdateSnapshot),
});

export const isAppSseEvent: Guard<AppSseEvent> = oneOf<AppSseEvent>(isJobSseEvent, isToolUpdateSseEvent);

const isFolderOpened = objectOf<OpenVideoFolderResponse>({ ok: literal(true), folderPath: isString });

export const isOpenVideoFolderResponse: Guard<OpenVideoFolderResponse> = isFolderOpened;

export const isOpenCompanionExtensionFolderResponse: Guard<OpenCompanionExtensionFolderResponse> = isFolderOpened;

export const isDeleteJobResponse = objectOf<DeleteJobResponse>({
  ok: literal(true),
  jobId: isString,
  deletedFiles: isBoolean,
});
