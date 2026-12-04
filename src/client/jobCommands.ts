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

const JOB_COMMANDS = ['cancel', 'retryDownload', 'retryTranslation', 'openVideoFolder', 'delete'] as const;

export type JobCommand = (typeof JOB_COMMANDS)[number];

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

function offeredWhenAllowed(check: JobCheck): JobCommandAvailability | undefined {
  return check.ok ? ENABLED : undefined;
}

function offeredUnlessBlockedByMoreThanMissingKey(check: JobCheck): JobCommandAvailability | undefined {
  if (check.ok) return ENABLED;
  if (check.code === 'MISSING_DEEPSEEK_API_KEY') {
    return { disabled: true, reason: { code: check.code, message: check.message } };
  }
  return undefined;
}

export function offeredJobCommands(job: Job, translationConfigured: boolean): OfferedJobCommands {
  const { facts, resolveLayout } = optimisticClientFacts(job, translationConfigured);
  const availability: Record<JobCommand, JobCommandAvailability | undefined> = {
    cancel: offeredWhenAllowed(cancelTransition(job)),
    retryDownload: offeredUnlessBlockedByMoreThanMissingKey(retryDownloadTransition(job, facts, resolveLayout)),
    retryTranslation: offeredUnlessBlockedByMoreThanMissingKey(retryTranslationTransition(job, facts)),
    openVideoFolder: offeredWhenAllowed(openVideoFolderTransition(job, facts)),
    delete: offeredWhenAllowed(deleteTransition(job, facts)),
  };
  const offered: OfferedJobCommands = {};
  for (const command of JOB_COMMANDS) {
    const value = availability[command];
    if (value) offered[command] = value;
  }
  return offered;
}

export type ExecutableJobCommand = Exclude<JobCommand, 'delete'>;

const FALLBACK_ERROR: Record<ExecutableJobCommand, string> = {
  cancel: '取消任务失败',
  retryDownload: '重试下载失败',
  retryTranslation: '重试翻译失败',
  openVideoFolder: '打开所在文件夹失败',
};

async function executeJobCommand(
  api: BiReelApiClient,
  command: ExecutableJobCommand,
  jobId: string,
): Promise<JobListInput | null> {
  switch (command) {
    case 'cancel':
      return { type: 'job', job: await api.cancelJob(jobId) };
    case 'retryDownload':
      return { type: 'job', job: await api.retryJobDownload(jobId) };
    case 'retryTranslation':
      return { type: 'job', job: await api.retryJobTranslation(jobId) };
    case 'openVideoFolder':
      await api.openVideoFolder(jobId);
      return null;
  }
}

export interface UseJobCommandsOptions {
  api: BiReelApiClient;
  dispatchJobList: Dispatch<JobListInput>;
  translationConfigured: boolean;
}

export interface JobCommands {
  offeredFor: (job: Job) => OfferedJobCommands;
  actionErrorFor: (jobId: string) => ErrorNotice | undefined;
  run: (jobId: string, command: ExecutableJobCommand) => Promise<void>;
  requestDelete: (jobId: string) => void;
  deleteJob: (jobId: string, options: { deleteFiles: boolean }) => Promise<void>;
}

export function useJobCommands({ api, dispatchJobList, translationConfigured }: UseJobCommandsOptions): JobCommands {
  const [actionErrors, setActionErrors] = useState<Record<string, ErrorNotice>>({});

  const clearActionError = useCallback((jobId: string) => {
    setActionErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  }, []);

  const run = useCallback(
    async (jobId: string, command: ExecutableJobCommand) => {
      clearActionError(jobId);
      try {
        const input = await executeJobCommand(api, command, jobId);
        if (input) dispatchJobList(input);
      } catch (err) {
        const notice = errorNotice(err, FALLBACK_ERROR[command]);
        setActionErrors((prev) => ({ ...prev, [jobId]: notice }));
      }
    },
    [api, dispatchJobList, clearActionError],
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
    actionErrorFor: (jobId) => actionErrors[jobId],
    run,
    requestDelete: clearActionError,
    deleteJob,
  };
}
