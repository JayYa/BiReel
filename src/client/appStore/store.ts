import type { AppSseEvent } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import { createEnvironmentSlice, type EnvironmentApi, type EnvironmentState } from './environmentSlice.js';
import { subscribeToJobEvents as subscribeViaEventSource } from './jobEventsSubscription.js';
export type { ExecutableJobCommand } from './jobsSlice.js';
import { createJobsSlice, type JobsApi, type JobsState } from './jobsSlice.js';
import { messageOf } from './messageOf.js';
import { createRequestGuard } from './requestGuard.js';
import { INITIAL_SETTINGS_STATE, createSettingsSlice, type SettingsApi, type SettingsState } from './settingsSlice.js';

export type SubscribeToJobEvents = (eventsUrl: string, onEvent: (event: AppSseEvent) => void) => () => void;

export interface AppStoreOptions {
  api: BiReelApiClient;
  subscribeToJobEvents?: SubscribeToJobEvents;
}

export interface AppStoreSnapshot extends JobsState, EnvironmentState, SettingsState {
  readonly loadError: string | null;
}

export interface AppStore extends JobsApi, EnvironmentApi, SettingsApi {
  getSnapshot: () => AppStoreSnapshot;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  dispose: () => void;
  loadInitialData: () => Promise<void>;
}

export function createAppStore({ api, subscribeToJobEvents = subscribeViaEventSource }: AppStoreOptions): AppStore {
  const listeners = new Set<() => void>();
  let started = false;
  let disposed = false;
  let unsubscribeJobEvents: (() => void) | null = null;
  const initialLoads = createRequestGuard();

  let snapshot: AppStoreSnapshot = {
    ...INITIAL_SETTINGS_STATE,
    environmentCheck: null,
    environmentCheckError: null,
    toolUpdate: null,
    toolUpdateError: null,
    jobs: [],
    jobsLoaded: false,
    loadError: null,
    jobCommandErrors: {},
  };

  const publish = (next: Partial<AppStoreSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  const getSnapshot = () => snapshot;
  const isDisposed = () => disposed;
  const jobsSlice = createJobsSlice(api, getSnapshot, publish, isDisposed);
  const environment = createEnvironmentSlice(api, getSnapshot, publish, isDisposed);
  const settingsSlice = createSettingsSlice(api, getSnapshot, publish, isDisposed, () => {
    environment.refresh(false).catch(() => undefined);
  });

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
    const applyInitialSettings = settingsSlice.beginInitialLoad();
    environment.loadInitial(isCurrent);
    try {
      const [settings, jobs] = await Promise.all([api.fetchSettings(), api.fetchJobs()]);
      if (disposed) return;
      const current = isCurrent();
      publish({
        ...jobsSlice.applySnapshot(jobs),
        ...(current ? applyInitialSettings(settings) : {}),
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
      settingsSlice.dispose();
      unsubscribeJobEvents?.();
      unsubscribeJobEvents = null;
      listeners.clear();
    },

    loadInitialData,

    ...environment.actions,
    ...jobsSlice.actions,
    ...settingsSlice.actions,
  };
}
