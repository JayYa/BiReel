import type { JobLifecycleErrorCode, JobLifecycleRejection } from '../shared/jobLifecycle.js';
import { JobValidationError } from './jobValidation.js';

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
  DOWNLOAD_DIR_INVALID: 400,
};

const JOB_LIFECYCLE_WIRE_CODE: Partial<Record<JobLifecycleErrorCode, string>> = {
  DOWNLOAD_DIR_INVALID: 'INVALID_DOWNLOAD_DIR',
};

export function jobLifecycleError(rejection: JobLifecycleRejection): JobValidationError {
  return new JobValidationError(
    rejection.message,
    JOB_LIFECYCLE_HTTP_STATUS[rejection.code],
    JOB_LIFECYCLE_WIRE_CODE[rejection.code] ?? rejection.code,
  );
}
