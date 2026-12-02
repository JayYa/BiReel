import type { JobLifecycleRejection, JobTransition } from '../../shared/jobLifecycle.js';
import type { Job } from '../../shared/types.js';
import { isoNow, type Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';

export interface StageRun<BeginArgs extends unknown[], Progress, Outcome> {
  readonly signal: AbortSignal;
  begin(...args: BeginArgs): Promise<Job | null>;
  progress(progress: Progress): void;
  settle(outcome: Outcome): Promise<void>;
  stopped(): boolean;
}

export interface StageTransitions<BeginArgs extends unknown[], Progress, Outcome> {
  begin: (job: Job, ...args: BeginArgs) => JobTransition;
  progress: (job: Job, progress: Progress) => JobTransition;
  settle: (job: Job, outcome: Outcome, now: string) => JobTransition;
}

export interface StageRunOptions<BeginArgs extends unknown[], Progress, Outcome> {
  jobId: string;
  signal: AbortSignal;
  isShuttingDown: () => boolean;
  clock: Clock;
  jobLedger: JobLedger;
  transitions: StageTransitions<BeginArgs, Progress, Outcome>;
  onSettled: (job: Job) => void;
}

interface StageStopped {
  ok: false;
  stopped: true;
}

const STAGE_STOPPED: StageStopped = { ok: false, stopped: true };

export function createStageRun<BeginArgs extends unknown[], Progress, Outcome>(
  options: StageRunOptions<BeginArgs, Progress, Outcome>,
): StageRun<BeginArgs, Progress, Outcome> {
  const { jobId, signal, isShuttingDown, clock, jobLedger, transitions, onSettled } = options;
  const stopped = () => isShuttingDown() || signal.aborted;
  const commit = async (transition: (current: Job) => JobTransition): Promise<Job | null> => {
    const written = await jobLedger.transition<JobLifecycleRejection | StageStopped>(jobId, (current) =>
      stopped() ? STAGE_STOPPED : transition(current),
    );
    return written.kind === 'applied' ? written.job : null;
  };

  return {
    signal,
    begin: (...args) => commit((current) => transitions.begin(current, ...args)),
    progress: (progress) => {
      commit((current) => transitions.progress(current, progress)).catch(() => {});
    },
    settle: async (outcome) => {
      const now = isoNow(clock);
      const settled = await commit((current) => transitions.settle(current, outcome, now));
      if (settled) {
        onSettled(settled);
      }
    },
    stopped,
  };
}
