import { createEnvironmentCheck, type RecheckOutcome } from './environmentCheck.js';
import type { ErrorNotice } from '../../shared/apiErrors.js';
import type {
  CreateJobRequest,
  EnvironmentCheckResult,
  Job,
  JobSseEvent,
  PublicSettings,
  SettingsUpdateInput,
} from '../../shared/types.js';
import { type BiReelApiClient, errorNotice } from '../api.js';
import { EXECUTABLE_JOB_COMMANDS, type ExecutableJobCommand } from './jobCommands.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
import { initialJobListState, type JobListInput, type JobListState, reduceJobList, selectJobs } from './jobList.js';

export type SubscribeToJobEvents = (eventsUrl: string, onEvent: (event: JobSseEvent) => void) => () => void;

export type AppStoreApi = Pick<
  BiReelApiClient,
  | 'fetchEnvironmentCheck'
  | 'fetchSettings'
  | 'updateSettings'
  | 'markCookieMigrationNoticeSeen'
  | 'fetchJobs'
  | 'createJob'
  | 'cancelJob'
  | 'retryJobDownload'
  | 'retryJobTranslation'
  | 'deleteJob'
  | 'openVideoFolder'
  | 'getEventsUrl'
>;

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
  createJob: (request: CreateJobRequest) => Promise<Job>;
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
  let settingsRevision = 0;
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

  const acceptSettings = (settings: PublicSettings) => {
    if (disposed) return;
    settingsRevision += 1;
    publish({ settings });
  };

  const loadInitialData = async (): Promise<void> => {
    if (disposed) return;
    initialLoadRevision += 1;
    const initialLoadRevisionAtStart = initialLoadRevision;
    const settingsRevisionAtStart = settingsRevision;
    checks.refresh();
    try {
      const [settings, jobs] = await Promise.all([api.fetchSettings(), api.fetchJobs()]);
      if (disposed) return;
      jobList = reduceJobList(jobList, { type: 'snapshot', ...jobs });
      const applySettings = settingsRevision === settingsRevisionAtStart;
      if (applySettings) settingsRevision += 1;
      const clearLoadError = initialLoadRevision === initialLoadRevisionAtStart;
      publish({
        jobs: selectJobs(jobList),
        jobsLoaded: true,
        ...(clearLoadError ? { loadError: null } : {}),
        ...(applySettings ? { settings } : {}),
      });
    } catch (err) {
      if (initialLoadRevision !== initialLoadRevisionAtStart) return;
      publish({ loadError: messageOf(err, '加载配置失败') });
    }
  };

  const setJobCommandError = (jobId: string, notice: ErrorNotice | null) => {
    const current = snapshot.jobCommandErrors;
    if (notice === null) {
      if (!(jobId in current)) return;
      const next = { ...current };
      delete next[jobId];
      publish({ jobCommandErrors: next });
      return;
    }
    publish({ jobCommandErrors: { ...current, [jobId]: notice } });
  };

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
      checks.dispose();
      unsubscribeJobEvents?.();
      unsubscribeJobEvents = null;
      listeners.clear();
    },

    loadInitialData,

    recheckEnvironmentCheckUncached: checks.recheck,
    retryEnvironmentCheck: checks.retry,

    async saveSettings(patch) {
      const updated = await api.updateSettings(patch);
      acceptSettings(updated);
      checks.refresh();
      return updated;
    },

    async acknowledgeCookieMigrationNotice() {
      const revisionAtStart = settingsRevision;
      try {
        const updated = await api.markCookieMigrationNoticeSeen();
        if (settingsRevision !== revisionAtStart) return;
        acceptSettings(updated);
      } catch {
        return;
      }
    },

    async createJob(request) {
      const created = await api.createJob(request);
      applyJobInput({ type: 'job', job: created });
      return created;
    },

    async runJobCommand(jobId, command) {
      setJobCommandError(jobId, null);
      const { execute, fallbackError } = EXECUTABLE_JOB_COMMANDS[command];
      try {
        const input = await execute(api, jobId);
        if (input) applyJobInput(input);
      } catch (err) {
        setJobCommandError(jobId, errorNotice(err, fallbackError));
      }
    },

    clearJobCommandError: (jobId) => setJobCommandError(jobId, null),

    async deleteJob(jobId, options) {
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
