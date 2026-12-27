import type { YtDlpFailure, YtDlpFailureKind } from './types.js';

const JOB_COMMAND_ERROR_CODES = [
  'EXPORT_NOT_APPLICABLE',
  'JOB_CHANGED',
  'JOB_NOT_CANCELLABLE',
  'JOB_IS_ACTIVE',
  'VIDEO_FOLDER_NOT_FOUND',
  'TRANSLATION_NOT_APPLICABLE',
  'MISSING_DEEPSEEK_API_KEY',
  'JOB_RETRY_INSPECTION_NOT_ALLOWED',
  'JOB_RETRY_DOWNLOAD_NOT_ALLOWED',
  'SOURCE_SUBTITLE_MISSING',
  'INVALID_DOWNLOAD_DIR',
  'VIDEO_FOLDER_IN_USE',
] as const;

export type JobCommandErrorCode = (typeof JOB_COMMAND_ERROR_CODES)[number];

const API_ERROR_CODES = [
  ...JOB_COMMAND_ERROR_CODES,
  'JOB_NOT_FOUND',
  'JOB_VALIDATION_ERROR',
  'INVALID_VIDEO_URL',
  'INVALID_SUBTITLE_TRACK',
  'UNSAFE_VIDEO_FOLDER_PATH',
  'DELETE_FILES_FAILED',
  'FOLDER_PICKER_UNAVAILABLE',
  'FOLDER_PICKER_BUSY',
  'TOOL_UPDATE_BUSY',
  'TOOL_UPDATE_NOT_SUPPORTED',
  'TOOL_UPDATE_NOT_RUNNING',
  'TOOL_UPDATE_IN_PROGRESS',
  'SETTINGS_SAVE_FAILED',
  'INVALID_COOKIE_SOURCE',
  'INVALID_COOKIE_PUSH',
  'UNTRUSTED_COOKIE_PUSH_ORIGIN',
  'NON_LOOPBACK_HOST',
  'CROSS_SITE_REQUEST',
  'API_ROUTE_NOT_FOUND',
  'YT_DLP_FAILURE',
  'INTERNAL_ERROR',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

const API_ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(API_ERROR_CODES);

const NEEDS_SETTINGS_FIX: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  'MISSING_DEEPSEEK_API_KEY',
  'INVALID_DOWNLOAD_DIR',
]);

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
  return typeof value === 'string' && API_ERROR_CODE_SET.has(value);
}

export interface ErrorNotice {
  message: string;
  hint?: string;
  needsSettingsFix: boolean;
}

export function errorNoticeForCode(code: ApiErrorCode | undefined, message: string): ErrorNotice {
  return { message, needsSettingsFix: code !== undefined && NEEDS_SETTINGS_FIX.has(code) };
}

export function errorNoticeForYtDlpFailure(failure: YtDlpFailure): ErrorNotice {
  return {
    message: failure.message,
    hint: failure.hint,
    needsSettingsFix: YT_DLP_FAILURE_NEEDS_SETTINGS_FIX[failure.kind],
  };
}
