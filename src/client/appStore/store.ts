import type { ErrorNotice } from '../../shared/apiErrors.js';
import type {
  CookiesTestRequest,
  CookiesTestResponse,
  CreateJobRequest,
  DeepSeekTestRequest,
  DeepSeekTestResponse,
  EnvironmentCheckResult,
  InspectVideoResponse,
  Job,
  JobSseEvent,
  OpenCompanionExtensionFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SettingsUpdateInput,
} from '../../shared/types.js';
import { type BiReelApiClient, errorNotice } from '../api.js';
import {
  EXECUTABLE_JOB_COMMANDS,
  type ExecutableJobCommand,
  type OfferedJobCommands,
  offeredJobCommands,
} from './jobCommands.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
import { initialJobListState, type JobListInput, type JobListState, reduceJobList, selectJobs } from './jobList.js';

export type SubscribeToJobEvents = (eventsUrl: string, onEvent: (event: JobSseEvent) => void) => () => void;

export interface AppStoreOptions {
  api: BiReelApiClient;
  subscribeToJobEvents?: SubscribeToJobEvents;
}

export interface AppStoreSnapshot {
  readonly settings: PublicSettings | null;
  readonly environmentCheck: EnvironmentCheckResult | null;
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
  recheckEnvironmentCheckUncached: () => Promise<void>;
  saveSettings: (
    patch: SettingsUpdateInput,
  ) => Promise<{ readonly settings: PublicSettings; readonly environmentCheck: Promise<void> }>;
  acknowledgeCookieMigrationNotice: () => Promise<void>;
  createJob: (request: CreateJobRequest) => Promise<Job>;
  offeredJobCommandsFor: (job: Job) => OfferedJobCommands;
  runJobCommand: (jobId: string, command: ExecutableJobCommand) => Promise<void>;
  clearJobCommandError: (jobId: string) => void;
  deleteJob: (jobId: string, options: { deleteFiles: boolean }) => Promise<void>;
  clearCompletedJobs: () => Promise<void>;
  inspectVideo: (url: string) => Promise<InspectVideoResponse>;
  pickFolder: (initialDir?: string) => Promise<PickFolderResponse>;
  warmupFolderPicker: () => Promise<void>;
  testDeepSeek: (payload: DeepSeekTestRequest) => Promise<DeepSeekTestResponse>;
  testCookies: (payload: CookiesTestRequest) => Promise<CookiesTestResponse>;
  openCompanionExtensionFolder: () => Promise<OpenCompanionExtensionFolderResponse>;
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
  let environmentCheckRevision = 0;
  let initialLoadRevision = 0;
  let loadErrorRevision = 0;

  const publish = (next: Partial<AppStoreSnapshot>) => {
    if (disposed) return;
    const settings = next.settings === undefined ? snapshot.settings : next.settings;
    snapshot = { ...snapshot, ...next, translationConfigured: settings?.translationConfigured ?? true };
    for (const listener of listeners) listener();
  };

  const publishLoadError = (message: string) => {
    if (disposed) return;
    loadErrorRevision += 1;
    publish({ loadError: message });
  };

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

  const fetchEnvironmentCheckInto = async (options: { refresh: boolean }): Promise<void> => {
    if (disposed) return;
    environmentCheckRevision += 1;
    const revision = environmentCheckRevision;
    try {
      const environmentCheck = await api.fetchEnvironmentCheck(options);
      if (environmentCheckRevision !== revision) return;
      publish({ environmentCheck });
    } catch (err) {
      if (environmentCheckRevision !== revision) return;
      publishLoadError(messageOf(err, '环境体检请求失败'));
    }
  };

  const loadInitialData = async (): Promise<void> => {
    if (disposed) return;
    initialLoadRevision += 1;
    const initialLoadRevisionAtStart = initialLoadRevision;
    const loadErrorRevisionAtStart = loadErrorRevision;
    const settingsRevisionAtStart = settingsRevision;
    environmentCheckRevision += 1;
    const environmentCheckRevisionAtStart = environmentCheckRevision;
    try {
      const [settings, environmentCheck, jobs] = await Promise.all([
        api.fetchSettings(),
        api.fetchEnvironmentCheck({ refresh: false }),
        api.fetchJobs(),
      ]);
      if (disposed) return;
      jobList = reduceJobList(jobList, { type: 'snapshot', ...jobs });
      const applySettings = settingsRevision === settingsRevisionAtStart;
      if (applySettings) settingsRevision += 1;
      const clearLoadError =
        initialLoadRevision === initialLoadRevisionAtStart && loadErrorRevision === loadErrorRevisionAtStart;
      publish({
        jobs: selectJobs(jobList),
        jobsLoaded: true,
        ...(clearLoadError ? { loadError: null } : {}),
        ...(applySettings ? { settings } : {}),
        ...(environmentCheckRevision === environmentCheckRevisionAtStart ? { environmentCheck } : {}),
      });
    } catch (err) {
      if (initialLoadRevision !== initialLoadRevisionAtStart) return;
      publishLoadError(messageOf(err, '加载配置失败'));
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
      unsubscribeJobEvents?.();
      unsubscribeJobEvents = null;
      listeners.clear();
    },

    loadInitialData,

    recheckEnvironmentCheckUncached: () => fetchEnvironmentCheckInto({ refresh: true }),

    async saveSettings(patch) {
      const updated = await api.updateSettings(patch);
      acceptSettings(updated);
      const environmentCheck = fetchEnvironmentCheckInto({ refresh: false });
      return { settings: updated, environmentCheck };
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

    offeredJobCommandsFor: (job) => offeredJobCommands(job, snapshot.translationConfigured),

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

    inspectVideo: (url) => api.inspectVideo(url),
    pickFolder: (initialDir) => api.pickFolder(initialDir),
    warmupFolderPicker: () => api.warmupFolderPicker(),
    testDeepSeek: (payload) => api.testDeepSeek(payload),
    testCookies: (payload) => api.testCookies(payload),
    openCompanionExtensionFolder: () => api.openCompanionExtensionFolder(),
  };
}
