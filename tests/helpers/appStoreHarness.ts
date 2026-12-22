import { createAppStore } from '../../src/client/appStore/index.js';
import type { EnvironmentCheckResult, JobsListResponse, PublicSettings } from '../../src/shared/types.js';
import { createFakeJobEvents, createGatedApi, makeEnvironmentCheck, makeSettings } from './fakeAppStoreApi.js';

export function setup() {
  const api = createGatedApi();
  const jobEvents = createFakeJobEvents();
  const store = createAppStore({ api: api.client, subscribeToJobEvents: jobEvents.subscribe });
  return { api, jobEvents, store };
}

export function resolveInitialLoad(
  api: ReturnType<typeof createGatedApi>,
  data: { settings?: PublicSettings; environmentCheck?: EnvironmentCheckResult; jobs?: JobsListResponse } = {},
) {
  api.fetchSettings.last().resolve(data.settings ?? makeSettings());
  api.fetchEnvironmentCheck.last().resolve(data.environmentCheck ?? makeEnvironmentCheck());
  api.fetchJobs.last().resolve(data.jobs ?? { jobs: [], revision: 0 });
}

export async function loadedStore(data: Parameters<typeof resolveInitialLoad>[1] = {}) {
  const harness = setup();
  const loading = harness.store.loadInitialData();
  resolveInitialLoad(harness.api, data);
  await loading;
  return harness;
}
