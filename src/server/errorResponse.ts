import type { ApiErrorCode } from '../shared/apiErrors.js';
import type { ApiErrorResponse } from '../shared/types.js';
import { FolderPickerUnavailableError } from './folderPicker.js';
import { JobLifecycleError, JobNotFoundError } from './jobErrors.js';
import { JobValidationError } from './jobValidation.js';
import { VideoFolderError, type VideoFolderErrorKind } from './videoFolder/index.js';

const API_ERROR_STATUS: Record<ApiErrorCode, number> = {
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
};

const VIDEO_FOLDER_ERROR_CODE: Record<VideoFolderErrorKind, ApiErrorCode> = {
  unsafe_path: 'UNSAFE_VIDEO_FOLDER_PATH',
  delete_failed: 'DELETE_FILES_FAILED',
};

function codedErrorOf(err: unknown): { code: ApiErrorCode; message: string } | null {
  if (
    err instanceof JobValidationError ||
    err instanceof JobNotFoundError ||
    err instanceof JobLifecycleError ||
    err instanceof FolderPickerUnavailableError
  ) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof VideoFolderError) {
    return { code: VIDEO_FOLDER_ERROR_CODE[err.kind], message: err.message };
  }
  return null;
}

export interface ErrorResponse {
  status: number;
  body: ApiErrorResponse;
}

export function errorResponseOf(err: unknown): ErrorResponse {
  const coded = codedErrorOf(err);
  if (coded !== null) {
    return { status: API_ERROR_STATUS[coded.code], body: { error: coded.message, code: coded.code } };
  }
  return { status: 500, body: { error: err instanceof Error ? err.message : '服务器内部错误' } };
}
