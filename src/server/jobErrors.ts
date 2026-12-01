import type { JobLifecycleErrorCode, JobLifecycleRejection } from '../shared/jobLifecycle.js';
import { JobValidationError } from './jobValidation.js';
import type { VideoFolderError, VideoFolderErrorKind } from './videoFolder/index.js';

const JOB_LIFECYCLE_HTTP_STATUS: Record<JobLifecycleErrorCode, number> = {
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
  STAGE_STOPPED: 409,
};

export function jobLifecycleError(rejection: JobLifecycleRejection): JobValidationError {
  return new JobValidationError(
    rejection.message,
    JOB_LIFECYCLE_HTTP_STATUS[rejection.code],
    rejection.code,
  );
}

const VIDEO_FOLDER_ERROR_RESPONSE: Record<VideoFolderErrorKind, { status: number; code: string }> = {
  unsafe_path: { status: 400, code: 'UNSAFE_VIDEO_FOLDER_PATH' },
  delete_failed: { status: 500, code: 'DELETE_FILES_FAILED' },
};

export function videoFolderJobError(err: VideoFolderError): JobValidationError {
  const { status, code } = VIDEO_FOLDER_ERROR_RESPONSE[err.kind];
  return new JobValidationError(err.message, status, code);
}
