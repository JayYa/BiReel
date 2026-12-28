import type { ErrorNotice } from '../../shared/apiErrors.js';
import type {
  AppSseEvent,
  StartDownloadRequest,
  EnvironmentCheckResult,
  Job,
  ManagedBinaryName,
  PublicSettings,
  SettingsUpdateInput,
  ToolUpdateSnapshot,
} from '../../shared/types.js';
import { type BiReelApiClient } from '../api.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
import { createJobsSlice } from './jobsSlice.js';
import { createEnvironmentSlice } from './environmentSlice.js';
import { createRequestGuard } from './requestGuard.js';
import { createSettingsDraftController, type SettingsDraft, type SettingsDraftSnapshot } from './settingsDraft.js';

export type RecheckOutcome = 'applied' | 'failed' | 'superseded';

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

export function createAppStore({ api, subscribeToJobEvents = subscribeViaEventSource }: AppStoreOptions): AppStore {
  const listeners = new Set<() => void>();
  let started = false;
  let disposed = false;
  let unsubscribeJobEvents: (() => void) | null = null;
  const initialLoads = createRequestGuard();
  let settingsRevision = 0;
  let pendingSave: Promise<PublicSettings> | undefined;
  const saveSettings = (patch: SettingsUpdateInput): Promise<PublicSettings> => {
    const write = async () => {
      if (disposed) throw new DOMException('AppStore disposed', 'AbortError');
      const settings = await api.updateSettings(patch);
      settingsRevision += 1;
      environment.refresh(false).catch(() => undefined);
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
    if (!disposed && settings && settingsAtStart === settingsRevision) publish(settingsPatch(settings));
  };

  const draftController = createSettingsDraftController({
    api,
    getSettings: () => snapshot.settings,
    saveSettings,
    acknowledgeCookieMigrationNotice,
    isDisposed: () => disposed,
    onSaved: (settings, settingsDraft) => publish({ settings, settingsDraft }),
    onChange: (settingsDraft) => publish({ settingsDraft }),
  });

  const settingsPatch = (settings: PublicSettings) => {
    settingsRevision += 1;
    return { settings, settingsDraft: draftController.hydrateUntouched(settings) };
  };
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
    const settings = next.settings === undefined ? snapshot.settings : next.settings;
    snapshot = { ...snapshot, ...next, translationConfigured: settings?.translationConfigured ?? true };
    for (const listener of listeners) listener();
  };

  const getSnapshot = () => snapshot;
  const isDisposed = () => disposed;
  const jobsSlice = createJobsSlice(api, getSnapshot, publish, isDisposed);
  const environment = createEnvironmentSlice(api, getSnapshot, publish, isDisposed);
  const applySseEvent = (event: AppSseEvent) => {
    if (event.type === 'tool_update') {
      environment.applyToolUpdate(event.update);
      return;
    }
    jobsSlice.applySseEvent(event);
  };

  const loadInitialData = async (): Promise<void> => {
    if (disposed) return;
    const isCurrent = initialLoads.begin();
    const settingsAtStart = settingsRevision;
    environment.loadInitial(isCurrent);
    try {
      const [settings, jobs] = await Promise.all([api.fetchSettings(), api.fetchJobs()]);
      if (disposed) return;
      const current = isCurrent();
      publish({
        ...jobsSlice.applySnapshot(jobs),
        ...(current && settingsAtStart === settingsRevision ? settingsPatch(settings) : {}),
        ...(current ? { loadError: null } : {}),
      });
    } catch (err) {
      if (!isCurrent()) return;
      publish({ loadError: Error.isError(err) ? err.message : '加载配置失败' });
    }
  };

  return {
    getSnapshot,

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

    ...environment.actions,
    ...jobsSlice.actions,
    settingsDraft: draftController.api,
  };
}
