import type { JobLifecycleErrorCode, JobLifecycleRejection } from '../shared/jobLifecycle.js';
import { JobValidationError } from './jobValidation.js';

const JOB_LIFECYCLE_HTTP_STATUS: Record<JobLifecycleErrorCode, number> = {
  JOB_NOT_CANCELLABLE: 409,
  JOB_IS_ACTIVE: 409,
  JOB_NOT_DOWNLOADING: 409,
};

export function jobLifecycleError(rejection: JobLifecycleRejection): JobValidationError {
  return new JobValidationError(
    rejection.message,
    JOB_LIFECYCLE_HTTP_STATUS[rejection.code],
    rejection.code,
  );
}
