import {
  cancelTransition,
  deleteTransition,
  type JobCheck,
  type JobLifecycleErrorCode,
  openVideoFolderTransition,
  optimisticClientFacts,
  retryDownloadTransition,
  retryTranslationTransition,
} from '../shared/jobLifecycle.js';
import type { ErrorNotice } from '../shared/apiErrors.js';
import type { Job, PublicSettings } from '../shared/types.js';
import { type Dispatch, useCallback, useState } from 'react';
import { type BiReelApiClient, errorNotice } from './api.js';
import type { JobListInput } from './jobList.js';

export type JobCommand = 'cancel' | 'retryDownload' | 'retryTranslation' | 'openVideoFolder' | 'delete';

export interface JobCommandDisabledReason {
  code: JobLifecycleErrorCode;
  message: string;
}

export type JobCommandAvailability = { disabled: false } | { disabled: true; reason: JobCommandDisabledReason };

export type OfferedJobCommands = Partial<Record<JobCommand, JobCommandAvailability>>;

export function isTranslationConfigured(settings: PublicSettings | null): boolean {
  return settings?.deepseek.hasApiKey ?? true;
}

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

interface ExecutableJobCommandSpec {
  execute: (api: BiReelApiClient, jobId: string) => Promise<JobListInput | null>;
  fallbackError: string;
}

const EXECUTABLE_JOB_COMMANDS: Record<ExecutableJobCommand, ExecutableJobCommandSpec> = {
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

export interface UseJobCommandsOptions {
  api: BiReelApiClient;
  dispatchJobList: Dispatch<JobListInput>;
  translationConfigured: boolean;
}

export interface JobCommands {
  offeredFor: (job: Job) => OfferedJobCommands;
  commandErrorFor: (jobId: string) => ErrorNotice | undefined;
  run: (jobId: string, command: ExecutableJobCommand) => Promise<void>;
  clearCommandError: (jobId: string) => void;
  deleteJob: (jobId: string, options: { deleteFiles: boolean }) => Promise<void>;
}

export function useJobCommands({ api, dispatchJobList, translationConfigured }: UseJobCommandsOptions): JobCommands {
  const [commandErrors, setCommandErrors] = useState<Record<string, ErrorNotice>>({});

  const clearCommandError = useCallback((jobId: string) => {
    setCommandErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  }, []);

  const run = useCallback(
    async (jobId: string, command: ExecutableJobCommand) => {
      clearCommandError(jobId);
      const { execute, fallbackError } = EXECUTABLE_JOB_COMMANDS[command];
      try {
        const input = await execute(api, jobId);
        if (input) dispatchJobList(input);
      } catch (err) {
        const notice = errorNotice(err, fallbackError);
        setCommandErrors((prev) => ({ ...prev, [jobId]: notice }));
      }
    },
    [api, dispatchJobList, clearCommandError],
  );

  const deleteJob = useCallback(
    async (jobId: string, options: { deleteFiles: boolean }) => {
      await api.deleteJob(jobId, options);
      dispatchJobList({ type: 'deleted', jobId });
    },
    [api, dispatchJobList],
  );

  return {
    offeredFor: (job) => offeredJobCommands(job, translationConfigured),
    commandErrorFor: (jobId) => commandErrors[jobId],
    run,
    clearCommandError,
    deleteJob,
  };
}
