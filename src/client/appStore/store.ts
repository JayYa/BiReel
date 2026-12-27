import { inspectionForVideo, previewStartDownload } from '../../shared/jobLifecycle.js';
import { normalizeYouTubeUrl } from '../../shared/youtubeUrl.js';
import type { ErrorNotice } from '../../shared/apiErrors.js';
import type {
  AppSseEvent,
  StartDownloadRequest,
  EnvironmentCheckResult,
  Job,
  JobSseEvent,
  ManagedBinaryName,
  PublicSettings,
  SettingsUpdateInput,
  ToolUpdateSnapshot,
} from '../../shared/types.js';
import { type BiReelApiClient, errorNotice } from '../api.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
import { initialJobListState, type JobListInput, type JobListState, reduceJobList, selectJobs } from './jobList.js';
import { createSettingsDraftController, type SettingsDraft, type SettingsDraftSnapshot } from './settingsDraft.js';

type RecheckOutcome = 'applied' | 'failed' | 'superseded';

export type InspectionSubmissionOutcome = { ok: true; job: Job; reused: boolean } | { ok: false; error: ErrorNotice };

export type InspectionSubmission =
  | { kind: 'not_ready' }
  | { kind: 'invalid_url'; error: ErrorNotice }
  | { kind: 'needs_repeat_confirmation' }
  | { kind: 'accepted'; promise: Promise<InspectionSubmissionOutcome> };

export type SubscribeToJobEvents = (eventsUrl: string, onEvent: (event: AppSseEvent) => void) => () => void;

export type ExecutableJobCommand =
  | 'cancel'
  | 'deleteRecord'
  | 'retryInspection'
  | 'retryDownload'
  | 'export'
  | 'retryTranslation'
  | 'openVideoFolder';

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

export interface AppStoreOptions {
  api: BiReelApiClient;
  subscribeToJobEvents?: SubscribeToJobEvents;
}

export interface AppStoreSnapshot {
  readonly settings: PublicSettings | null;
  readonly settingsDraft: SettingsDraftSnapshot;
  readonly environmentCheck: EnvironmentCheckResult | null;
  readonly environmentCheckError: string | null;
  readonly toolUpdate: ToolUpdateSnapshot | null;
  readonly toolUpdateError: string | null;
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
  startToolUpdate: (tool: ManagedBinaryName) => Promise<void>;
  cancelToolUpdate: () => Promise<void>;
  readonly settingsDraft: SettingsDraft;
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
  return Error.isError(err) ? err.message : fallback;
}

export function createAppStore({ api, subscribeToJobEvents = subscribeViaEventSource }: AppStoreOptions): AppStore {
  const commandErrorTokens = new Map<string, symbol>();
  const cancellations = new Map<string, Promise<JobListInput | null>>();
  const listeners = new Set<() => void>();
  let jobList: JobListState = initialJobListState;
  let started = false;
  let disposed = false;
  let unsubscribeJobEvents: (() => void) | null = null;
  let initialLoadRevision = 0;
  let settingsRevision = 0;
  let pendingSave: Promise<PublicSettings> | undefined;
  let checkRevision = 0;
  let retryCheckUncached = false;
  let lastRecheckedUpdateId: string | null = null;
  let initialUpdateId: string | null = null;

  const saveSettings = (patch: SettingsUpdateInput): Promise<PublicSettings> => {
    const write = async () => {
      if (disposed) throw new DOMException('AppStore disposed', 'AbortError');
      const settings = await api.updateSettings(patch);
      publish({ settings });
      runEnvironmentCheck(false).catch(() => undefined);
      return settings;
    };
    const result = pendingSave ? pendingSave.then(write, write) : write();
    pendingSave = result;
    return result.finally(() => {
      if (pendingSave === result) pendingSave = undefined;
    });
  };

  const acknowledgeCookieMigrationNotice = async () => {
    const settingsAtStart = settingsRevision;
    const settings = await api.markCookieMigrationNoticeSeen().catch(() => null);
    if (settings && settingsAtStart === settingsRevision) publish({ settings });
  };

  const draftController = createSettingsDraftController({
    api,
    getSettings: () => snapshot.settings,
    saveSettings,
    acknowledgeCookieMigrationNotice,
    isDisposed: () => disposed,
    onChange: (settingsDraft) => publish({ settingsDraft }),
  });

  let snapshot: AppStoreSnapshot = {
    settings: null,
    settingsDraft: draftController.getSnapshot(),
    environmentCheck: null,
    environmentCheckError: null,
    toolUpdate: null,
    toolUpdateError: null,
    jobs: [],
    jobsLoaded: false,
    loadError: null,
    jobCommandErrors: {},
    translationConfigured: true,
  };

  const publish = (next: Partial<AppStoreSnapshot>) => {
    if (disposed) return;
    const settingsChanged = next.settings !== undefined;
    if (settingsChanged) settingsRevision += 1;
    const settings = settingsChanged ? next.settings : snapshot.settings;
    snapshot = { ...snapshot, ...next, translationConfigured: settings?.translationConfigured ?? true };
    if (settingsChanged && settings) {
      const settingsDraft = draftController.syncFromSettings(settings);
      if (settingsDraft !== snapshot.settingsDraft) {
        snapshot = { ...snapshot, settingsDraft };
      }
    }
    for (const listener of listeners) listener();
  };

  const runEnvironmentCheck = async (refresh: boolean): Promise<RecheckOutcome> => {
    if (disposed) return 'superseded';
    const request = ++checkRevision;
    let result: EnvironmentCheckResult;
    try {
      result = await api.fetchEnvironmentCheck({ refresh });
    } catch (err) {
      if (disposed || request !== checkRevision) return 'superseded';
      retryCheckUncached = refresh;
      publish({ environmentCheckError: Error.isError(err) && err.message.trim() ? err.message : '环境体检请求失败' });
      return 'failed';
    }
    if (disposed || request !== checkRevision) return 'superseded';
    publish({ environmentCheck: result, environmentCheckError: null });
    return 'applied';
  };

  const applyJobInput = (input: JobListInput) => {
    if (disposed) return;
    jobList = reduceJobList(jobList, input);
    publish({
      jobs: selectJobs(jobList),
      ...(input.type === 'snapshot' ? { jobsLoaded: true } : {}),
    });
  };

  const applyToolUpdate = (update: ToolUpdateSnapshot | null) => {
    if (disposed) return;
    const prev = snapshot.toolUpdate;
    if (update && prev && prev.id === update.id) {
      if (prev.status !== 'running' && update.status === 'running') return;
      if (prev.status === 'running' && update.status === 'running' && update.output.length < prev.output.length) {
        return;
      }
    }
    publish({ toolUpdate: update, ...(update ? { toolUpdateError: null } : {}) });
    if (
      update &&
      update.status === 'succeeded' &&
      update.id !== initialUpdateId &&
      lastRecheckedUpdateId !== update.id
    ) {
      lastRecheckedUpdateId = update.id;
      runEnvironmentCheck(true).catch(() => undefined);
    }
  };

  const applySseEvent = (event: AppSseEvent) => {
    if (event.type === 'tool_update') {
      applyToolUpdate(event.update);
      return;
    }
    applyJobInput(jobListInputOf(event));
  };

  const loadInitialData = async (): Promise<void> => {
    if (disposed) return;
    const request = ++initialLoadRevision;
    const settingsAtStart = settingsRevision;
    runEnvironmentCheck(false).catch(() => undefined);
    api
      .fetchToolUpdate()
      .then((res) => {
        if (!disposed && snapshot.toolUpdate === null && res.update !== null) {
          if (res.update.status === 'succeeded') initialUpdateId = res.update.id;
          publish({ toolUpdate: res.update });
        }
      })
      .catch(() => undefined);
    try {
      const [settings, jobs] = await Promise.all([api.fetchSettings(), api.fetchJobs()]);
      if (disposed) return;
      jobList = reduceJobList(jobList, { type: 'snapshot', ...jobs });
      const current = request === initialLoadRevision;
      publish({
        jobs: selectJobs(jobList),
        jobsLoaded: true,
        ...(current && settingsAtStart === settingsRevision ? { settings } : {}),
        ...(current ? { loadError: null } : {}),
      });
    } catch (err) {
      if (request !== initialLoadRevision) return;
      publish({ loadError: messageOf(err, '加载配置失败') });
    }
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

  const deleteJob: AppStore['deleteJob'] = async (jobId, options) => {
    setJobCommandError(jobId, null);
    await api.deleteJob(jobId, options);
    applyJobInput({ type: 'deleted', jobId });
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
      unsubscribeJobEvents = subscribeToJobEvents(api.getEventsUrl(), applySseEvent);
      loadInitialData().catch(() => undefined);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      draftController.dispose();
      unsubscribeJobEvents?.();
      unsubscribeJobEvents = null;
      listeners.clear();
    },

    loadInitialData,

    recheckEnvironmentCheckUncached: () => runEnvironmentCheck(true),
    async retryEnvironmentCheck() {
      await runEnvironmentCheck(retryCheckUncached);
    },

    async startToolUpdate(tool) {
      publish({ toolUpdateError: null });
      try {
        const update = await api.startToolUpdate(tool);
        applyToolUpdate(update);
      } catch (err) {
        publish({ toolUpdateError: messageOf(err, '启动工具更新失败') });
      }
    },

    async cancelToolUpdate() {
      try {
        const update = await api.cancelToolUpdate();
        applyToolUpdate(update);
      } catch (err) {
        publish({ toolUpdateError: messageOf(err, '取消工具更新失败') });
      }
    },

    settingsDraft: draftController.api,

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
          const current = snapshot.jobs.find((job) => job.id === jobId);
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
      const completedIds = snapshot.jobs.filter((job) => job.status === 'completed').map((job) => job.id);
      for (const jobId of completedIds) {
        if (disposed) return;
        await deleteJob(jobId, { deleteFiles: false });
      }
    },
  };
}
