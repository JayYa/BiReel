import type { BiReelApiClient } from '../api.js';
import type { JobListInput } from './jobList.js';

export type ExecutableJobCommand = 'cancel' | 'retryDownload' | 'retryTranslation' | 'openVideoFolder';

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
