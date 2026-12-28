import { messageOf } from './messageOf.js';
import type { AppSseEvent, PublicSettings, SettingsUpdateInput } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
export type { ExecutableJobCommand, InspectionSubmission, InspectionSubmissionOutcome } from './jobsSlice.js';
import { createJobsSlice, type JobsApi, type JobsState } from './jobsSlice.js';
import { createEnvironmentSlice, type EnvironmentApi, type EnvironmentState } from './environmentSlice.js';
import { createRequestGuard } from './requestGuard.js';
import { createSettingsDraftController, type SettingsDraft, type SettingsDraftSnapshot } from './settingsDraft.js';

export type SubscribeToJobEvents = (eventsUrl: string, onEvent: (event: AppSseEvent) => void) => () => void;

export interface AppStoreOptions {
  api: BiReelApiClient;
  subscribeToJobEvents?: SubscribeToJobEvents;
}

export interface AppStoreSnapshot extends JobsState, EnvironmentState {
  readonly settings: PublicSettings | null;
  readonly settingsDraft: SettingsDraftSnapshot;
  readonly loadError: string | null;
  readonly translationConfigured: boolean;
}

export interface AppStore extends JobsApi, EnvironmentApi {
  getSnapshot: () => AppStoreSnapshot;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  dispose: () => void;
  loadInitialData: () => Promise<void>;
  readonly settingsDraft: SettingsDraft;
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
      publish({ loadError: messageOf(err, '加载配置失败') });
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
