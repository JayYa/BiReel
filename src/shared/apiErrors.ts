import type { JobLifecycleErrorCode } from './jobLifecycle.js';
import type { YtDlpFailure, YtDlpFailureKind } from './types.js';

export type ApiErrorCode =
  | JobLifecycleErrorCode
  | 'JOB_NOT_FOUND'
  | 'JOB_VALIDATION_ERROR'
  | 'INVALID_VIDEO_URL'
  | 'INVALID_SOURCE_VIDEO'
  | 'INVALID_SUBTITLE_TRACK'
  | 'UNSAFE_VIDEO_FOLDER_PATH'
  | 'DELETE_FILES_FAILED'
  | 'FOLDER_PICKER_UNAVAILABLE'
  | 'SETTINGS_SAVE_FAILED'
  | 'INVALID_COOKIE_SOURCE'
  | 'CUSTOM_TERMS_VERSION_CONFLICT'
  | 'CUSTOM_TERMS_LOCKED'
  | 'INVALID_CUSTOM_TERM'
  | 'DUPLICATE_CUSTOM_TERM'
  | 'CUSTOM_TERM_NOT_FOUND'
  | 'PRE_ANALYSIS_FAILED'
  | 'INVALID_COOKIE_PUSH'
  | 'UNTRUSTED_COOKIE_PUSH_ORIGIN'
  | 'NON_LOOPBACK_HOST'
  | 'CROSS_SITE_REQUEST'
  | 'API_ROUTE_NOT_FOUND'
  | 'YT_DLP_FAILURE'
  | 'INTERNAL_ERROR';

const NEEDS_SETTINGS_FIX: Record<ApiErrorCode, boolean> = {
  JOB_NOT_CANCELLABLE: false,
  JOB_IS_ACTIVE: false,
  JOB_NOT_QUEUED_FOR_DOWNLOAD: false,
  JOB_NOT_DOWNLOADING: false,
  JOB_NOT_QUEUED_FOR_TRANSLATION: false,
  JOB_NOT_TRANSLATING: false,
  VIDEO_FOLDER_NOT_FOUND: false,
  TRANSLATION_NOT_APPLICABLE: false,
  MISSING_DEEPSEEK_API_KEY: true,
  JOB_RETRY_DOWNLOAD_NOT_ALLOWED: false,
  SOURCE_SUBTITLE_MISSING: false,
  INVALID_DOWNLOAD_DIR: true,
  JOB_CHANGED: false,
  VIDEO_FOLDER_IN_USE: false,
  JOB_NOT_FOUND: false,
  JOB_VALIDATION_ERROR: false,
  INVALID_VIDEO_URL: false,
  INVALID_SOURCE_VIDEO: false,
  INVALID_SUBTITLE_TRACK: false,
  UNSAFE_VIDEO_FOLDER_PATH: false,
  DELETE_FILES_FAILED: false,
  FOLDER_PICKER_UNAVAILABLE: false,
  SETTINGS_SAVE_FAILED: false,
  INVALID_COOKIE_SOURCE: false,
  CUSTOM_TERMS_VERSION_CONFLICT: false,
  CUSTOM_TERMS_LOCKED: false,
  INVALID_CUSTOM_TERM: false,
  DUPLICATE_CUSTOM_TERM: false,
  CUSTOM_TERM_NOT_FOUND: false,
  PRE_ANALYSIS_FAILED: false,
  INVALID_COOKIE_PUSH: false,
  UNTRUSTED_COOKIE_PUSH_ORIGIN: false,
  NON_LOOPBACK_HOST: false,
  CROSS_SITE_REQUEST: false,
  API_ROUTE_NOT_FOUND: false,
  YT_DLP_FAILURE: false,
  INTERNAL_ERROR: false,
};

const YT_DLP_FAILURE_NEEDS_SETTINGS_FIX: Record<YtDlpFailureKind, boolean> = {
  yt_dlp_missing: true,
  synced_cookies_missing: true,
  login_required: true,
  browser_locked_or_encrypted: true,
  browser_not_found: true,
  video_unavailable: false,
  ffmpeg_missing: true,
  js_challenge_unsolved: false,
  unknown: false,
};

export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && Object.hasOwn(NEEDS_SETTINGS_FIX, value);
}

export interface ErrorNotice {
  message: string;
  hint?: string;
  needsSettingsFix: boolean;
}

export function errorNoticeForCode(code: ApiErrorCode | undefined, message: string): ErrorNotice {
  return { message, needsSettingsFix: code === undefined ? false : NEEDS_SETTINGS_FIX[code] };
}

export function errorNoticeForYtDlpFailure(failure: YtDlpFailure): ErrorNotice {
  return {
    message: failure.message,
    hint: failure.hint,
    needsSettingsFix: YT_DLP_FAILURE_NEEDS_SETTINGS_FIX[failure.kind],
  };
}
