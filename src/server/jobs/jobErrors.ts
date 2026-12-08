import type { JobLifecycleErrorCode, JobLifecycleRejection } from '../../shared/jobLifecycle.js';
import { CodedError } from '../codedError.js';

export class JobNotFoundError extends CodedError<'JOB_NOT_FOUND'> {
  constructor() {
    super('JOB_NOT_FOUND', '未找到对应的任务记录。');
  }
}

export class JobLifecycleError extends CodedError<JobLifecycleErrorCode> {
  constructor(rejection: JobLifecycleRejection) {
    super(rejection.code, rejection.message);
  }
}
