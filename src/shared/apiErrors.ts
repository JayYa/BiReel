import type { JobLifecycleErrorCode } from './jobLifecycle.js';

export type ApiErrorCode =
  | JobLifecycleErrorCode
  | 'JOB_NOT_FOUND'
  | 'JOB_VALIDATION_ERROR'
  | 'INVALID_VIDEO_URL'
  | 'INVALID_SOURCE_VIDEO'
  | 'INVALID_SUBTITLE_TRACK'
  | 'UNSAFE_VIDEO_FOLDER_PATH'
  | 'DELETE_FILES_FAILED'
  | 'FOLDER_PICKER_UNAVAILABLE';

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
};

export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && Object.hasOwn(NEEDS_SETTINGS_FIX, value);
}

export interface ErrorNotice {
  message: string;
  needsSettingsFix: boolean;
}

export function errorNoticeForCode(code: ApiErrorCode | undefined, message: string): ErrorNotice {
  return { message, needsSettingsFix: code === undefined ? false : NEEDS_SETTINGS_FIX[code] };
}
