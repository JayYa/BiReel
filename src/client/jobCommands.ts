import type { ErrorNotice } from '../shared/apiErrors.js';
import type { Job } from '../shared/types.js';
import { type Dispatch, useCallback, useState } from 'react';
import { type BiReelApiClient, errorNotice } from './api.js';
import {
  EXECUTABLE_JOB_COMMANDS,
  type ExecutableJobCommand,
  type OfferedJobCommands,
  offeredJobCommands,
} from './appStore/jobCommands.js';
import type { JobListInput } from './jobList.js';

export {
  type ExecutableJobCommand,
  type JobCommandAvailability,
  type OfferedJobCommands,
} from './appStore/jobCommands.js';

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
