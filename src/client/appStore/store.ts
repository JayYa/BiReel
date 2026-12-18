import { previewStartDownload } from '../../shared/jobCommandPreview.js';
import { inspectionForVideo } from '../../shared/jobLifecycle.js';
import { normalizeYouTubeUrl } from '../../shared/youtubeUrl.js';
import { createSavedSettings } from './savedSettings.js';
import { createEnvironmentCheck, type RecheckOutcome } from './environmentCheck.js';
import type { ErrorNotice } from '../../shared/apiErrors.js';
import type {
  StartDownloadRequest,
  EnvironmentCheckResult,
  Job,
  JobSseEvent,
  PublicSettings,
  SettingsUpdateInput,
} from '../../shared/types.js';
import { type BiReelApiClient, errorNotice } from '../api.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
import { initialJobListState, type JobListInput, type JobListState, reduceJobList, selectJobs } from './jobList.js';

export type InspectionSubmissionOutcome = { ok: true; job: Job } | { ok: false; error: ErrorNotice };

export type InspectionSubmission =
  | { kind: 'not_ready' }
  | { kind: 'invalid_url'; error: ErrorNotice }
  | { kind: 'needs_repeat_confirmation' }
  | { kind: 'accepted'; promise: Promise<InspectionSubmissionOutcome> };

export type SubscribeToJobEvents = (eventsUrl: string, onEvent: (event: JobSseEvent) => void) => () => void;

export type AppStoreApi = Pick<
  BiReelApiClient,
  | 'fetchEnvironmentCheck'
  | 'fetchSettings'
  | 'updateSettings'
  | 'markCookieMigrationNoticeSeen'
  | 'fetchJobs'
  | 'createJob'
  | 'startDownload'
  | 'cancelJob'
  | 'retryJobInspection'
  | 'retryJobDownload'
  | 'retryJobTranslation'
  | 'deleteJob'
  | 'openVideoFolder'
  | 'getEventsUrl'
>;

export type ExecutableJobCommand =
  | 'cancel'
  | 'deleteRecord'
  | 'retryInspection'
  | 'retryDownload'
  | 'retryTranslation'
  | 'openVideoFolder';

interface ExecutableJobCommandSpec {
  execute: (api: AppStoreApi, jobId: string) => Promise<JobListInput | null>;
  fallbackError: string;
}

const EXECUTABLE_JOB_COMMANDS: Record<ExecutableJobCommand, ExecutableJobCommandSpec> = {
  cancel: {
    execute: async (api, jobId) => {
      const job = await api.cancelJob(jobId);
      return job ? { type: 'job', job } : { type: 'deleted', jobId };
    },
    fallbackError: '取消任务失败',
  },
  deleteRecord: {
    execute: async (api, jobId) => {
      await api.deleteJob(jobId, { deleteFiles: false });
      return { type: 'deleted', jobId };
    },
    fallbackError: '删除任务失败',
  },
  retryInspection: {
    execute: async (api, jobId) => ({ type: 'job', job: await api.retryJobInspection(jobId) }),
    fallbackError: '重试解析失败',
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

export interface AppStoreOptions {
  api: AppStoreApi;
  subscribeToJobEvents?: SubscribeToJobEvents;
}

export interface AppStoreSnapshot {
  readonly settings: PublicSettings | null;
  readonly environmentCheck: EnvironmentCheckResult | null;
  readonly environmentCheckError: string | null;
  readonly jobs: readonly Job[];
  readonly jobsLoaded: boolean;
  readonly loadError: string | null;
  readonly jobCommandErrors: Readonly<Record<string, ErrorNotice>>;
  readonly translationConfigured: boolean;
}

export interface AppStore {
  getSnapshot: () => AppStoreSnapshot;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  dispose: () => void;
  loadInitialData: () => Promise<void>;
  retryEnvironmentCheck: () => Promise<void>;
  recheckEnvironmentCheckUncached: () => Promise<RecheckOutcome>;
  saveSettings: (patch: SettingsUpdateInput) => Promise<PublicSettings>;
  acknowledgeCookieMigrationNotice: () => Promise<void>;
  submitInspection: (rawUrl: string, options?: { confirmRepeat?: boolean }) => InspectionSubmission;
  startDownload(jobId: string, request: StartDownloadRequest): Promise<void>;
  runJobCommand: (jobId: string, command: ExecutableJobCommand) => Promise<void>;
  clearJobCommandError: (jobId: string) => void;
  deleteJob: (jobId: string, options: { deleteFiles: boolean }) => Promise<void>;
  clearCompletedJobs: () => Promise<void>;
}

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

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function createAppStore({ api, subscribeToJobEvents = subscribeViaEventSource }: AppStoreOptions): AppStore {
  const commandErrorTokens = new Map<string, symbol>();
  const cancellations = new Map<string, Promise<JobListInput | null>>();
  const listeners = new Set<() => void>();
  let snapshot: AppStoreSnapshot = {
    settings: null,
    environmentCheck: null,
    environmentCheckError: null,
    jobs: [],
    jobsLoaded: false,
    loadError: null,
    jobCommandErrors: {},
    translationConfigured: true,
  };
  let jobList: JobListState = initialJobListState;
  let started = false;
  let disposed = false;
  let unsubscribeJobEvents: (() => void) | null = null;
  let initialLoadRevision = 0;

  const publish = (next: Partial<AppStoreSnapshot>) => {
    if (disposed) return;
    const settings = next.settings === undefined ? snapshot.settings : next.settings;
    snapshot = { ...snapshot, ...next, translationConfigured: settings?.translationConfigured ?? true };
    for (const listener of listeners) listener();
  };

  const checks = createEnvironmentCheck(api, publish);

  const applyJobInput = (input: JobListInput) => {
    if (disposed) return;
    jobList = reduceJobList(jobList, input);
    publish({
      jobs: selectJobs(jobList),
      ...(input.type === 'snapshot' ? { jobsLoaded: true } : {}),
    });
  };

  const savedSettings = createSavedSettings(
    api,
    (settings) => publish({ settings }),
    () => checks.refresh(),
  );

  const loadInitialData = async (): Promise<void> => {
    if (disposed) return;
    initialLoadRevision += 1;
    const initialLoadRevisionAtStart = initialLoadRevision;
    checks.refresh();
    try {
      const [commitSettingsIfCurrent, jobs] = await Promise.all([
        savedSettings.prepareInitialSettings(),
        api.fetchJobs(),
      ]);
      if (disposed) return;
      jobList = reduceJobList(jobList, { type: 'snapshot', ...jobs });
      const clearLoadError = initialLoadRevision === initialLoadRevisionAtStart;
      publish({
        jobs: selectJobs(jobList),
        jobsLoaded: true,
        ...commitSettingsIfCurrent(),
        ...(clearLoadError ? { loadError: null } : {}),
      });
    } catch (err) {
      if (initialLoadRevision !== initialLoadRevisionAtStart) return;
      publish({ loadError: messageOf(err, '加载配置失败') });
    }
  };

  async function ensureInspectionJob(url: string, inspection: Job | undefined): Promise<InspectionSubmissionOutcome> {
    try {
      if (inspection) {
        const cancellation = cancellations.get(inspection.id);
        if (cancellation) await cancellation;
        else if (inspection.status !== 'inspection_failed') return { ok: true, job: inspection };
        setJobCommandError(inspection.id, null);
      }
      const job = await api.createJob({ url });
      applyJobInput({ type: 'job', job });
      return { ok: true, job };
    } catch (err) {
      return { ok: false, error: errorNotice(err, '创建解析任务失败') };
    }
  }

  const setJobCommandError = (jobId: string, notice: ErrorNotice | null) => {
    const current = snapshot.jobCommandErrors;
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

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start() {
      if (started || disposed) return;
      started = true;
      unsubscribeJobEvents = subscribeToJobEvents(api.getEventsUrl(), (event) => applyJobInput(jobListInputOf(event)));
      loadInitialData().catch(() => undefined);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      savedSettings.dispose();
      checks.dispose();
      unsubscribeJobEvents?.();
      unsubscribeJobEvents = null;
      listeners.clear();
    },

    loadInitialData,

    recheckEnvironmentCheckUncached: checks.recheck,
    retryEnvironmentCheck: checks.retry,

    saveSettings: savedSettings.save,
    acknowledgeCookieMigrationNotice: savedSettings.acknowledgeCookieMigrationNotice,

    submitInspection(rawUrl, options) {
      if (!snapshot.jobsLoaded) return { kind: 'not_ready' };
      let normalized;
      try {
        normalized = normalizeYouTubeUrl(rawUrl);
      } catch (err) {
        return { kind: 'invalid_url', error: errorNotice(err, '视频链接无效') };
      }
      const { originalUrl, videoId } = normalized;
      const matches = snapshot.jobs.filter((job) => job.videoId === videoId && job.status !== 'cancelled');
      const inspection = inspectionForVideo(matches, videoId);
      if (!options?.confirmRepeat && !inspection && matches.length) return { kind: 'needs_repeat_confirmation' };
      return { kind: 'accepted', promise: ensureInspectionJob(originalUrl, inspection) };
    },
    async startDownload(jobId, request) {
      await executeCommand(jobId, '开始下载失败', async () => {
        const job = snapshot.jobs.find((job) => job.id === jobId);
        const blocked = job && previewStartDownload(job, request.subtitleTrackId, snapshot.translationConfigured);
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
          const operation = execute(api, jobId);
          if (command === 'cancel') cancellations.set(jobId, operation);
          return operation;
        });
      } finally {
        if (command === 'cancel') cancellations.delete(jobId);
      }
    },

    clearJobCommandError: (jobId) => setJobCommandError(jobId, null),

    async deleteJob(jobId, options) {
      setJobCommandError(jobId, null);
      await api.deleteJob(jobId, options);
      applyJobInput({ type: 'deleted', jobId });
    },

    async clearCompletedJobs() {
      const completedIds = snapshot.jobs.filter((job) => job.status === 'completed').map((job) => job.id);
      for (const jobId of completedIds) {
        if (disposed) return;
        await api.deleteJob(jobId, { deleteFiles: false });
        applyJobInput({ type: 'deleted', jobId });
      }
    },
  };
}
