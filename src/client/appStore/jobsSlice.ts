import { inspectionForVideo, previewStartDownload } from '../../shared/jobLifecycle.js';
import { normalizeYouTubeUrl } from '../../shared/youtubeUrl.js';
import type { ErrorNotice } from '../../shared/apiErrors.js';
import type { Job, JobSseEvent, JobsListResponse, StartDownloadRequest } from '../../shared/types.js';
import { type BiReelApiClient, errorNotice } from '../api.js';
export type InspectionSubmissionOutcome = { ok: true; job: Job; reused: boolean } | { ok: false; error: ErrorNotice };

export type InspectionSubmission =
  | { kind: 'not_ready' }
  | { kind: 'invalid_url'; error: ErrorNotice }
  | { kind: 'needs_repeat_confirmation' }
  | { kind: 'accepted'; promise: Promise<InspectionSubmissionOutcome> };

export type ExecutableJobCommand =
  | 'cancel'
  | 'deleteRecord'
  | 'retryInspection'
  | 'retryDownload'
  | 'export'
  | 'retryTranslation'
  | 'openVideoFolder';

export interface JobsState {
  readonly jobs: readonly Job[];
  readonly jobsLoaded: boolean;
  readonly jobCommandErrors: Readonly<Record<string, ErrorNotice>>;
}
export interface JobsApi {
  submitInspection: (rawUrl: string, options?: { confirmRepeat?: boolean }) => InspectionSubmission;
  startDownload(jobId: string, request: StartDownloadRequest): Promise<void>;
  runJobCommand: (jobId: string, command: ExecutableJobCommand) => Promise<void>;
  clearJobCommandError: (jobId: string) => void;
  deleteJob: (jobId: string, options: { deleteFiles: boolean }) => Promise<void>;
  clearCompletedJobs: () => Promise<void>;
}

interface JobListState {
  readonly jobs: Job[];
  readonly tombstones: ReadonlySet<string>;
}

type JobListInput =
  | { type: 'snapshot'; jobs: Job[]; revision: number }
  | { type: 'job'; job: Job }
  | { type: 'deleted'; jobId: string };

const initialJobListState: JobListState = { jobs: [], tombstones: new Set() };

function reduceJobList(state: JobListState, input: JobListInput): JobListState {
  switch (input.type) {
    case 'snapshot':
      return applySnapshot(state, input.jobs, input.revision);
    case 'deleted':
      return {
        jobs: state.jobs.filter((job) => job.id !== input.jobId),
        tombstones: new Set(state.tombstones).add(input.jobId),
      };
    case 'job':
      return applyJob(state, input.job);
  }
}

function applySnapshot(state: JobListState, snapshotJobs: Job[], cutoff: number): JobListState {
  const localById = new Map(state.jobs.map((job) => [job.id, job]));
  const live = snapshotJobs.filter((job) => !state.tombstones.has(job.id));
  const jobs = live.map((incoming) => {
    const local = localById.get(incoming.id);
    return local && local.revision > incoming.revision ? local : incoming;
  });
  const snapshotIds = new Set(live.map((job) => job.id));
  const newerLocal = state.jobs.filter((job) => !snapshotIds.has(job.id) && job.revision > cutoff);
  return { ...state, jobs: [...newerLocal, ...jobs] };
}

function applyJob(state: JobListState, incoming: Job): JobListState {
  if (state.tombstones.has(incoming.id)) {
    return state;
  }
  const local = state.jobs.find((job) => job.id === incoming.id);
  if (!local) {
    return { ...state, jobs: [incoming, ...state.jobs] };
  }
  if (local.revision >= incoming.revision) {
    return state;
  }
  return { ...state, jobs: state.jobs.map((job) => (job === local ? incoming : job)) };
}

function selectJobs(state: JobListState): Job[] {
  return state.jobs.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}
interface ExecutableJobCommandSpec {
  execute: (api: BiReelApiClient, job: Job) => Promise<JobListInput | null>;
  fallbackError: string;
}

const EXECUTABLE_JOB_COMMANDS: Record<ExecutableJobCommand, ExecutableJobCommandSpec> = {
  cancel: {
    execute: async (api, { id: jobId }) => {
      const job = await api.cancelJob(jobId);
      return job ? { type: 'job', job } : { type: 'deleted', jobId };
    },
    fallbackError: '取消任务失败',
  },
  deleteRecord: {
    execute: async (api, { id: jobId }) => {
      await api.deleteJob(jobId, { deleteFiles: false });
      return { type: 'deleted', jobId };
    },
    fallbackError: '删除任务失败',
  },
  retryInspection: {
    execute: async (api, { id: jobId }) => ({ type: 'job', job: await api.retryJobInspection(jobId) }),
    fallbackError: '重试解析失败',
  },
  retryDownload: {
    execute: async (api, { id: jobId }) => ({ type: 'job', job: await api.retryJobDownload(jobId) }),
    fallbackError: '重试下载失败',
  },
  export: {
    execute: async (api, { id, revision }) => ({ type: 'job', job: await api.exportJob(id, revision) }),
    fallbackError: '导出失败',
  },
  retryTranslation: {
    execute: async (api, { id: jobId }) => ({ type: 'job', job: await api.retryJobTranslation(jobId) }),
    fallbackError: '重试翻译失败',
  },
  openVideoFolder: {
    execute: async (api, { id: jobId }) => {
      await api.openVideoFolder(jobId);
      return null;
    },
    fallbackError: '打开所在文件夹失败',
  },
};

function jobListInputOf(event: JobSseEvent): JobListInput {
  switch (event.type) {
    case 'snapshot':
      return event;
    case 'job_updated':
      return { type: 'job', job: event.job };
    case 'job_deleted':
      return { type: 'deleted', jobId: event.jobId };
  }
}

export function createJobsSlice(
  api: BiReelApiClient,
  getSnapshot: () => JobsState & { readonly translationConfigured: boolean },
  publish: (patch: Partial<JobsState>) => void,
  isDisposed: () => boolean,
) {
  const commandErrorTokens = new Map<string, symbol>();
  const cancellations = new Map<string, Promise<JobListInput | null>>();
  let jobList: JobListState = initialJobListState;
  function merge(input: JobListInput) {
    jobList = reduceJobList(jobList, input);
    return { jobs: selectJobs(jobList), ...(input.type === 'snapshot' ? { jobsLoaded: true } : {}) };
  }
  const applyJobInput = (input: JobListInput) => {
    if (!isDisposed()) publish(merge(input));
  };

  async function ensureInspectionJob(url: string, inspection: Job | undefined): Promise<InspectionSubmissionOutcome> {
    try {
      if (inspection) {
        const cancellation = cancellations.get(inspection.id);
        if (cancellation) await cancellation;
        else if (inspection.status !== 'inspection_failed') return { ok: true, job: inspection, reused: true };
        setJobCommandError(inspection.id, null);
      }
      const job = await api.createJob({ url });
      applyJobInput({ type: 'job', job });
      return { ok: true, job, reused: false };
    } catch (err) {
      return { ok: false, error: errorNotice(err, '创建解析任务失败') };
    }
  }

  const setJobCommandError = (jobId: string, notice: ErrorNotice | null) => {
    const current = getSnapshot().jobCommandErrors;
    if (notice === null) {
      commandErrorTokens.delete(jobId);
      if (!(jobId in current)) return;
      const next = { ...current };
      delete next[jobId];
      publish({ jobCommandErrors: next });
      return;
    }
    publish({ jobCommandErrors: { ...current, [jobId]: notice } });
  };

  async function executeCommand(jobId: string, fallback: string, execute: () => Promise<JobListInput | null>) {
    setJobCommandError(jobId, null);
    const token = Symbol();
    commandErrorTokens.set(jobId, token);
    try {
      const input = await execute();
      if (input) applyJobInput(input);
    } catch (err) {
      if (commandErrorTokens.get(jobId) === token) setJobCommandError(jobId, errorNotice(err, fallback));
    } finally {
      if (commandErrorTokens.get(jobId) === token) commandErrorTokens.delete(jobId);
    }
  }

  const deleteJob: JobsApi['deleteJob'] = async (jobId, options) => {
    setJobCommandError(jobId, null);
    await api.deleteJob(jobId, options);
    applyJobInput({ type: 'deleted', jobId });
  };

  const actions: JobsApi = {
    submitInspection(rawUrl, options) {
      if (!getSnapshot().jobsLoaded) return { kind: 'not_ready' };
      let normalized;
      try {
        normalized = normalizeYouTubeUrl(rawUrl);
      } catch (err) {
        return { kind: 'invalid_url', error: errorNotice(err, '视频链接无效') };
      }
      const { originalUrl, videoId } = normalized;
      const matches = getSnapshot().jobs.filter((job) => job.videoId === videoId && job.status !== 'cancelled');
      const inspection = inspectionForVideo(matches, videoId);
      if (!options?.confirmRepeat && !inspection && matches.length) return { kind: 'needs_repeat_confirmation' };
      return { kind: 'accepted', promise: ensureInspectionJob(originalUrl, inspection) };
    },
    async startDownload(jobId, request) {
      await executeCommand(jobId, '开始下载失败', async () => {
        const job = getSnapshot().jobs.find((job) => job.id === jobId);
        const blocked = job && previewStartDownload(job, request.subtitleTrackId, getSnapshot().translationConfigured);
        if (blocked) {
          setJobCommandError(jobId, blocked);
          return null;
        }
        return { type: 'job', job: await api.startDownload(jobId, request) };
      });
    },

    async runJobCommand(jobId, command) {
      if (command === 'cancel' && cancellations.has(jobId)) return;
      const { execute, fallbackError } = EXECUTABLE_JOB_COMMANDS[command];
      try {
        await executeCommand(jobId, fallbackError, () => {
          const current = getSnapshot().jobs.find((job) => job.id === jobId);
          if (!current) throw Error('未找到对应的任务记录。');
          const operation = execute(api, current);
          if (command === 'cancel') cancellations.set(jobId, operation);
          return operation;
        });
      } finally {
        if (command === 'cancel') cancellations.delete(jobId);
      }
    },

    clearJobCommandError: (jobId) => setJobCommandError(jobId, null),

    deleteJob,

    async clearCompletedJobs() {
      const completedIds = getSnapshot()
        .jobs.filter((job) => job.status === 'completed')
        .map((job) => job.id);
      for (const jobId of completedIds) {
        if (isDisposed()) return;
        await deleteJob(jobId, { deleteFiles: false });
      }
    },
  };

  return {
    actions,
    applySseEvent: (event: JobSseEvent) => applyJobInput(jobListInputOf(event)),
    applySnapshot(data: JobsListResponse) {
      return merge({ type: 'snapshot', ...data });
    },
  };
}
