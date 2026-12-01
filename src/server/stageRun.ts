import type { JobTransition } from '../shared/jobLifecycle.js';
import type { Job } from '../shared/types.js';
import { isoNow, type Clock } from './clock.js';

export interface StageRun<BeginArgs extends unknown[], Progress, Outcome> {
  readonly signal: AbortSignal;
  begin(...args: BeginArgs): Promise<Job | null>;
  progress(progress: Progress): void;
  settle(outcome: Outcome): Promise<void>;
  stopped(): boolean;
  cancelled(): boolean;
}

export interface StageTransitions<BeginArgs extends unknown[], Progress, Outcome> {
  begin: (job: Job, ...args: BeginArgs) => JobTransition;
  progress: (job: Job, progress: Progress) => JobTransition;
  settle: (job: Job, outcome: Outcome, now: string) => JobTransition;
}

export type StageCommit = (
  jobId: string,
  isStopped: () => boolean,
  transition: (current: Job) => JobTransition,
) => Promise<Job | null>;

export interface StageRunOptions<BeginArgs extends unknown[], Progress, Outcome> {
  jobId: string;
  signal: AbortSignal;
  isShuttingDown: () => boolean;
  clock: Clock;
  commit: StageCommit;
  transitions: StageTransitions<BeginArgs, Progress, Outcome>;
  onSettled: (job: Job) => void;
}

export function createStageRun<BeginArgs extends unknown[], Progress, Outcome>(
  options: StageRunOptions<BeginArgs, Progress, Outcome>,
): StageRun<BeginArgs, Progress, Outcome> {
  const { jobId, signal, isShuttingDown, clock, commit, transitions, onSettled } = options;
  const stopped = () => isShuttingDown() || signal.aborted;

  return {
    signal,
    begin: (...args) => commit(jobId, stopped, (current) => transitions.begin(current, ...args)),
    progress: (progress) => {
      void commit(jobId, stopped, (current) => transitions.progress(current, progress));
    },
    settle: async (outcome) => {
      const now = isoNow(clock);
      const settled = await commit(jobId, stopped, (current) =>
        transitions.settle(current, outcome, now),
      );
      if (settled) {
        onSettled(settled);
      }
    },
    stopped,
    cancelled: () => signal.aborted && !isShuttingDown(),
  };
}
