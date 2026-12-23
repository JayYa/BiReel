import { JOB_STATUSES, type JobStatus } from '../../src/shared/types.js';

export const ACTIVE_JOB_STATUSES: JobStatus[] = [
  'queued_inspection',
  'inspecting',
  'queued_download',
  'downloading',
  'queued_export',
  'exporting',
  'queued_translation',
  'translating',
];

export const FINISHED_JOB_STATUSES = JOB_STATUSES.filter((status) => !ACTIVE_JOB_STATUSES.includes(status));
