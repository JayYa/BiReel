import {
  cancelTransition,
  deleteTransition,
  type JobCheck,
  type JobCommandErrorCode,
  openVideoFolderTransition,
  optimisticClientFacts,
  retryDownloadTransition,
  retryTranslationTransition,
} from '../../shared/jobLifecycle.js';
import type { Job } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import type { JobListInput } from './jobList.js';

export type JobCommand = 'cancel' | 'retryDownload' | 'retryTranslation' | 'openVideoFolder' | 'delete';

export interface JobCommandDisabledReason {
  code: JobCommandErrorCode;
  message: string;
}

export type JobCommandAvailability = { disabled: false } | { disabled: true; reason: JobCommandDisabledReason };

export type OfferedJobCommands = Partial<Record<JobCommand, JobCommandAvailability>>;

const ENABLED: JobCommandAvailability = { disabled: false };

function offeredUnlessBlockedByMoreThanMissingKey(check: JobCheck): JobCommandAvailability | undefined {
  if (check.ok) return ENABLED;
  if (check.code === 'MISSING_DEEPSEEK_API_KEY') {
    return { disabled: true, reason: { code: check.code, message: check.message } };
  }
  return undefined;
}

export function offeredJobCommands(job: Job, translationConfigured: boolean): OfferedJobCommands {
  const { facts, resolveLayout } = optimisticClientFacts(job, translationConfigured);
  const offered: OfferedJobCommands = {};
  if (cancelTransition(job).ok) offered.cancel = ENABLED;
  const retryDownload = offeredUnlessBlockedByMoreThanMissingKey(retryDownloadTransition(job, facts, resolveLayout));
  if (retryDownload) offered.retryDownload = retryDownload;
  const retryTranslation = offeredUnlessBlockedByMoreThanMissingKey(retryTranslationTransition(job, facts));
  if (retryTranslation) offered.retryTranslation = retryTranslation;
  if (openVideoFolderTransition(job, facts).ok) offered.openVideoFolder = ENABLED;
  if (deleteTransition(job, facts).ok) offered.delete = ENABLED;
  return offered;
}

export type ExecutableJobCommand = Exclude<JobCommand, 'delete'>;

export type JobCommandApi = Pick<
  BiReelApiClient,
  'cancelJob' | 'retryJobDownload' | 'retryJobTranslation' | 'openVideoFolder'
>;

interface ExecutableJobCommandSpec {
  execute: (api: JobCommandApi, jobId: string) => Promise<JobListInput | null>;
  fallbackError: string;
}

export const EXECUTABLE_JOB_COMMANDS: Record<ExecutableJobCommand, ExecutableJobCommandSpec> = {
  cancel: {
    execute: async (api, jobId) => ({ type: 'job', job: await api.cancelJob(jobId) }),
    fallbackError: '取消任务失败',
  },
  retryDownload: {
    execute: async (api, jobId) => ({ type: 'job', job: await api.retryJobDownload(jobId) }),
    fallbackError: '重试下载失败',
  },
  retryTranslation: {
    execute: async (api, jobId) => ({ type: 'job', job: await api.retryJobTranslation(jobId) }),
    fallbackError: '重试翻译失败',
  },
  openVideoFolder: {
    execute: async (api, jobId) => {
      await api.openVideoFolder(jobId);
      return null;
    },
    fallbackError: '打开所在文件夹失败',
  },
};
