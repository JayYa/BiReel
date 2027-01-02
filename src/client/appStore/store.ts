import type { AppSseEvent } from '../../shared/types.js';
import { type BiReelApiClient, errorMessage } from '../api.js';
import { createEnvironmentSlice, type EnvironmentApi, type EnvironmentState } from './environmentSlice.js';
export type { ExecutableJobCommand } from './jobsSlice.js';
import { createJobsSlice, type JobsApi, type JobsState } from './jobsSlice.js';
import { createRequestGuard } from './requestGuard.js';
import { INITIAL_SETTINGS_STATE, createSettingsSlice, type SettingsApi, type SettingsState } from './settingsSlice.js';

export interface AppStoreOptions {
  api: BiReelApiClient;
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

export function createAppStore({ api }: AppStoreOptions): AppStore {
  const listeners = new Set<() => void>();
  let started = false;
  let disposed = false;
  let unsubscribeEvents: (() => void) | null = null;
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
      publish({ loadError: errorMessage(err, '加载配置失败') });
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
      unsubscribeEvents = api.subscribeToEvents(applySseEvent);
      loadInitialData().catch(() => undefined);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      settingsSlice.dispose();
      unsubscribeEvents?.();
      unsubscribeEvents = null;
      listeners.clear();
    },

    loadInitialData,

    ...environment.actions,
    ...jobsSlice.actions,
    ...settingsSlice.actions,
  };
}
