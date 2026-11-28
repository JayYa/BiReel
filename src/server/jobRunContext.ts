import type { Job } from '../shared/types.js';
import type { SettingsStore } from './settingsStore.js';
import type { Clock } from './clock.js';

export type ConditionalJobUpdate = (
  jobId: string,
  predicate: (current: Job) => boolean,
  updater: (current: Job) => Job,
) => Promise<{ job: Job | null; updated: boolean }>;

export interface JobRunContext {
  settingsStore: SettingsStore;
  updateJobIf: ConditionalJobUpdate;
  isShuttingDown: () => boolean;
  clock: Clock;
}
