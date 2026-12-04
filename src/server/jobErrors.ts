import type { JobLifecycleErrorCode, JobLifecycleRejection } from '../shared/jobLifecycle.js';

export class JobNotFoundError extends Error {
  readonly code = 'JOB_NOT_FOUND';

  constructor() {
    super('未找到对应的任务记录。');
    this.name = 'JobNotFoundError';
  }
}

export class JobLifecycleError extends Error {
  readonly code: JobLifecycleErrorCode;

  constructor(rejection: JobLifecycleRejection) {
    super(rejection.message);
    this.name = 'JobLifecycleError';
    this.code = rejection.code;
  }
}
