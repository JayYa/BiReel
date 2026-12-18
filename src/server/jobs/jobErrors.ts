import type { ApiErrorCode } from '../../shared/apiErrors.js';
import type { JobCommandErrorCode, JobCommandRejection } from '../../shared/jobLifecycle.js';
import { CodedError } from '../codedError.js';

export class JobNotFoundError extends CodedError<'JOB_NOT_FOUND'> {
  constructor() {
    super('JOB_NOT_FOUND', '未找到对应的任务记录。');
  }
}

export class JobLifecycleError extends CodedError<JobCommandErrorCode> {
  constructor(rejection: JobCommandRejection) {
    super(rejection.code, rejection.message);
  }
}

type JobValidationErrorCode = Extract<ApiErrorCode, 'JOB_VALIDATION_ERROR' | 'INVALID_SUBTITLE_TRACK'>;

export class JobValidationError extends CodedError<JobValidationErrorCode> {
  constructor(message: string, code: JobValidationErrorCode) {
    super(code, message);
  }
}
