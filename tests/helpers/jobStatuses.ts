import type { JobStatus } from '../../src/shared/types.js';

export const ALL_JOB_STATUSES: JobStatus[] = [
  'queued_download',
  'downloading',
  'queued_translation',
  'translating',
  'completed',
  'download_failed',
  'translation_failed',
  'cancelled',
];

export const ACTIVE_JOB_STATUSES: JobStatus[] = [
  'queued_download',
  'downloading',
  'queued_translation',
  'translating',
];

export const FINISHED_JOB_STATUSES = ALL_JOB_STATUSES.filter(
  (status) => !ACTIVE_JOB_STATUSES.includes(status),
);

export function statusesExcept(...excluded: JobStatus[]): JobStatus[] {
  return ALL_JOB_STATUSES.filter((status) => !excluded.includes(status));
}
