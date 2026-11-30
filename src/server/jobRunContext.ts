import type { JobTransition } from '../shared/jobLifecycle.js';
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

export function applyJobTransition(
  ctx: JobRunContext,
  jobId: string,
  transition: (current: Job) => JobTransition,
): Promise<{ job: Job | null; updated: boolean }> {
  return ctx.updateJobIf(
    jobId,
    (current) => transition(current).ok,
    (current) => {
      const result = transition(current);
      return result.ok ? result.job : current;
    },
  );
}
