import type { ApiErrorCode } from '../shared/apiErrors.js';
import type { ApiErrorResponse, YtDlpFailureKind } from '../shared/types.js';
import { ApiRouteNotFoundError } from './apiRouteNotFound.js';
import { FolderPickerUnavailableError } from './folderPicker.js';
import { JobLifecycleError, JobNotFoundError } from './jobErrors.js';
import { JobValidationError } from './jobValidation.js';
import { LoopbackGuardError } from './loopbackGuard.js';
import { CookieSourceInputError, SettingsSaveError } from './settingsStore.js';
import { SourceVideoUrlError } from './sourceVideo.js';
import { CookiePushOriginError, SyncedCookiesInputError } from './syncedCookies.js';
import { VideoFolderError, type VideoFolderErrorKind } from './videoFolder/index.js';
import { YtDlpError } from './ytDlp/index.js';

type CodedApiErrorCode = Exclude<ApiErrorCode, 'YT_DLP_FAILURE'>;

const API_ERROR_STATUS: Record<CodedApiErrorCode, number> = {
  JOB_NOT_CANCELLABLE: 409,
  JOB_IS_ACTIVE: 409,
  JOB_NOT_QUEUED_FOR_DOWNLOAD: 409,
  JOB_NOT_DOWNLOADING: 409,
  JOB_NOT_QUEUED_FOR_TRANSLATION: 409,
  JOB_NOT_TRANSLATING: 409,
  VIDEO_FOLDER_NOT_FOUND: 404,
  TRANSLATION_NOT_APPLICABLE: 400,
  MISSING_DEEPSEEK_API_KEY: 400,
  JOB_RETRY_DOWNLOAD_NOT_ALLOWED: 409,
  SOURCE_SUBTITLE_MISSING: 400,
  INVALID_DOWNLOAD_DIR: 400,
  JOB_CHANGED: 409,
  VIDEO_FOLDER_IN_USE: 409,
  JOB_NOT_FOUND: 404,
  JOB_VALIDATION_ERROR: 400,
  INVALID_VIDEO_URL: 400,
  INVALID_SOURCE_VIDEO: 400,
  INVALID_SUBTITLE_TRACK: 400,
  UNSAFE_VIDEO_FOLDER_PATH: 400,
  DELETE_FILES_FAILED: 500,
  FOLDER_PICKER_UNAVAILABLE: 503,
  SETTINGS_SAVE_FAILED: 400,
  INVALID_COOKIE_SOURCE: 400,
  INVALID_COOKIE_PUSH: 400,
  UNTRUSTED_COOKIE_PUSH_ORIGIN: 403,
  NON_LOOPBACK_HOST: 403,
  CROSS_SITE_REQUEST: 403,
  API_ROUTE_NOT_FOUND: 404,
  INTERNAL_ERROR: 500,
};

const YT_DLP_FAILURE_STATUS: Record<YtDlpFailureKind, number> = {
  yt_dlp_missing: 502,
  synced_cookies_missing: 409,
  login_required: 502,
  browser_locked_or_encrypted: 502,
  browser_not_found: 502,
  video_unavailable: 502,
  ffmpeg_missing: 502,
  js_challenge_unsolved: 502,
  unknown: 502,
};

const VIDEO_FOLDER_ERROR_CODE: Record<VideoFolderErrorKind, CodedApiErrorCode> = {
  unsafe_path: 'UNSAFE_VIDEO_FOLDER_PATH',
  delete_failed: 'DELETE_FILES_FAILED',
};

function codedErrorOf(err: unknown): { code: CodedApiErrorCode; message: string } {
  if (
    err instanceof JobValidationError ||
    err instanceof JobNotFoundError ||
    err instanceof JobLifecycleError ||
    err instanceof FolderPickerUnavailableError ||
    err instanceof SourceVideoUrlError ||
    err instanceof SettingsSaveError ||
    err instanceof CookieSourceInputError ||
    err instanceof SyncedCookiesInputError ||
    err instanceof CookiePushOriginError ||
    err instanceof LoopbackGuardError ||
    err instanceof ApiRouteNotFoundError
  ) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof VideoFolderError) {
    return { code: VIDEO_FOLDER_ERROR_CODE[err.kind], message: err.message };
  }
  return { code: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : '服务器内部错误' };
}

export interface ErrorResponse {
  status: number;
  body: ApiErrorResponse;
}

export function errorResponseOf(err: unknown): ErrorResponse {
  if (err instanceof YtDlpError) {
    return {
      status: YT_DLP_FAILURE_STATUS[err.failure.kind],
      body: { error: err.message, code: 'YT_DLP_FAILURE', failure: err.failure },
    };
  }
  const { code, message } = codedErrorOf(err);
  return { status: API_ERROR_STATUS[code], body: { error: message, code } };
}
