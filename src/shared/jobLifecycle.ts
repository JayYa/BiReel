import type { Job, JobStatus } from './types.js';

export type JobLifecycleErrorCode =
  | 'JOB_NOT_CANCELLABLE'
  | 'JOB_IS_ACTIVE'
  | 'VIDEO_FOLDER_NOT_FOUND';

export interface JobLifecycleRejection {
  ok: false;
  code: JobLifecycleErrorCode;
  message: string;
}

export type JobTransition = { ok: true; job: Job } | JobLifecycleRejection;

export const ACTIVE_JOB_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>([
  'queued_download',
  'downloading',
  'queued_translation',
  'translating',
]);

export function isActiveJob(job: Job): boolean {
  return ACTIVE_JOB_STATUSES.has(job.status);
}

function reject(code: JobLifecycleErrorCode, message: string): JobLifecycleRejection {
  return { ok: false, code, message };
}

export function cancelTransition(job: Job): JobTransition {
  if (!isActiveJob(job)) {
    return reject('JOB_NOT_CANCELLABLE', '当前任务已结束，无法取消。');
  }
  return { ok: true, job: { ...job, status: 'cancelled', errorMessage: null } };
}

export function deleteTransition(job: Job): JobTransition {
  if (isActiveJob(job)) {
    return reject(
      'JOB_IS_ACTIVE',
      '进行中的任务无法直接删除，请先点击「取消」中止任务后再删除。',
    );
  }
  return { ok: true, job };
}

export function canOpenJobFolder(job: Job): boolean {
  return job.output.videoFolder !== '';
}

export function openFolderTransition(job: Job): JobTransition {
  if (!canOpenJobFolder(job)) {
    return reject('VIDEO_FOLDER_NOT_FOUND', '该任务尚未生成本地文件夹。');
  }
  return { ok: true, job };
}

export type TranslationOutcome =
  | { kind: 'completed'; bilingualSubtitlePath: string; totalCues: number }
  | { kind: 'failed'; errorMessage: string };

export function translationOutcomeTransition(
  job: Job,
  outcome: TranslationOutcome,
  now: string,
): Job | null {
  if (outcome.kind === 'failed') {
    if (job.status !== 'queued_translation' && job.status !== 'translating') {
      return null;
    }
    return { ...job, status: 'translation_failed', errorMessage: outcome.errorMessage };
  }
  if (job.status !== 'translating') {
    return null;
  }
  return {
    ...job,
    status: 'completed',
    translationProgress: { completedCues: outcome.totalCues, totalCues: outcome.totalCues },
    output: {
      ...job.output,
      chineseSubtitlePath: null,
      bilingualSubtitlePath: outcome.bilingualSubtitlePath,
    },
    errorMessage: null,
    completedAt: now,
  };
}
