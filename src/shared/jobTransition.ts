import type { Job } from './types.js';
import type { JobCommandErrorCode } from './apiErrors.js';
export interface JobCommandRejection {
  ok: false;
  code: JobCommandErrorCode;
  message: string;
}

type StageRejectionCode =
  | 'JOB_NOT_QUEUED_FOR_INSPECTION'
  | 'JOB_NOT_INSPECTING'
  | 'JOB_NOT_QUEUED_FOR_DOWNLOAD'
  | 'JOB_NOT_DOWNLOADING'
  | 'JOB_NOT_QUEUED_FOR_TRANSLATION'
  | 'JOB_NOT_EXPORTING'
  | 'JOB_NOT_QUEUED_FOR_EXPORT'
  | 'JOB_NOT_TRANSLATING';

interface StageRejection {
  ok: false;
  code: StageRejectionCode;
  message: string;
}

interface JobApplied {
  ok: true;
  job: Job;
}

export type JobTransition = JobApplied | JobCommandRejection;
export type StageTransition = JobApplied | StageRejection;
export const ok = (job: Job): JobApplied => ({ ok: true, job });
export const reject = (code: JobCommandErrorCode, message: string): JobCommandRejection => ({
  ok: false,
  code,
  message,
});
export const rejectStage = (code: StageRejectionCode, message: string): StageRejection => ({
  ok: false,
  code,
  message,
});
