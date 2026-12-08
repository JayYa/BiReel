import type { JobCommandRejection, StageRejection, StageTransition } from '../../../shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../../shared/types.js';
import { isoNow, type Clock } from '../../clock.js';
import type { JobLedger } from '../jobLedger.js';

export interface Stage<EnqueueOptions> {
  enqueue(jobId: string, options: EnqueueOptions): void;
  cancel(jobId: string): Promise<void>;
  shutdown(): Promise<void>;
}

export interface StageWorkHandle<Progress> {
  readonly signal: AbortSignal;
  stopped(): boolean;
  progress(progress: Progress): void;
}

export interface StageTransitions<Progress, Outcome> {
  progress: (job: Job, progress: Progress) => StageTransition;
  settle: (job: Job, outcome: Outcome, now: string) => StageTransition;
}

export interface StageDefinition<EnqueueOptions, Progress, Outcome> {
  name: string;
  runningStatus: Extract<JobStatus, 'downloading' | 'translating'>;
  transitions: StageTransitions<Progress, Outcome>;
  begin(job: Job): Promise<(current: Job) => StageTransition | JobCommandRejection>;
  work(job: Job, handle: StageWorkHandle<Progress>, options: EnqueueOptions): Promise<Outcome | 'stopped'>;
  failureOutcome(err: unknown): Outcome;
  onCancelled: (job: Job) => Promise<void>;
}

export interface StageOptions {
  jobLedger: JobLedger;
  clock: Clock;
  onSettled: (job: Job) => void;
}

const CANCEL_WAIT_MS = 2000;

interface StageStopped {
  ok: false;
  stopped: true;
}

const STAGE_STOPPED: StageStopped = { ok: false, stopped: true };

interface QueuedRun<EnqueueOptions> {
  jobId: string;
  options: EnqueueOptions;
}

interface ActiveRun {
  jobId: string;
  controller: AbortController;
  promise: Promise<void>;
}

function isRunning(run: ActiveRun | null, jobId: string): boolean {
  return run?.jobId === jobId && !run.controller.signal.aborted;
}

function waitBounded(clock: Clock, promise: Promise<unknown> | null): Promise<void> {
  if (!promise) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = clock.setTimeout(resolve, CANCEL_WAIT_MS);
    timer.unref();
    const settle = () => {
      timer.cancel();
      resolve();
    };
    promise.then(settle, settle);
  });
}

export function createStage<EnqueueOptions, Progress, Outcome>(
  definition: StageDefinition<EnqueueOptions, Progress, Outcome>,
  options: StageOptions,
): Stage<EnqueueOptions> {
  const { name, runningStatus, transitions, onCancelled } = definition;
  const { jobLedger, clock, onSettled } = options;
  const queue: QueuedRun<EnqueueOptions>[] = [];
  let active: ActiveRun | null = null;
  let pumping = false;
  let shuttingDown = false;

  const runJob = async (initialJob: Job, enqueued: EnqueueOptions, signal: AbortSignal): Promise<void> => {
    const stopped = () => signal.aborted;
    const commit = async (transition: (current: Job) => StageTransition | JobCommandRejection): Promise<Job | null> => {
      const written = await jobLedger.transition<StageRejection | JobCommandRejection | StageStopped>(
        initialJob.id,
        (current) => (stopped() ? STAGE_STOPPED : transition(current)),
      );
      return written.kind === 'applied' ? written.job : null;
    };

    const running = await commit(await definition.begin(initialJob));
    if (running?.status !== runningStatus) {
      return;
    }
    const handle: StageWorkHandle<Progress> = {
      signal,
      stopped,
      progress: (progress) => {
        commit((current) => transitions.progress(current, progress)).catch(() => {});
      },
    };
    let outcome: Outcome | 'stopped';
    try {
      outcome = await definition.work(running, handle, enqueued);
    } catch (err) {
      if (stopped()) {
        return;
      }
      outcome = definition.failureOutcome(err);
    }
    if (outcome === 'stopped' || stopped()) {
      return;
    }
    const now = isoNow(clock);
    const settled = await commit((current) => transitions.settle(current, outcome, now));
    if (settled) {
      onSettled(settled);
    }
  };

  const executeOne = async (run: QueuedRun<EnqueueOptions>, signal: AbortSignal): Promise<void> => {
    try {
      const job = await jobLedger.getById(run.jobId);
      if (signal.aborted || !job) {
        return;
      }
      await runJob(job, run.options, signal);
    } catch (err) {
      console.error(`[BiReel] ${name}任务 ${run.jobId} 运行出错：`, err);
    }
  };

  const pump = async (): Promise<void> => {
    if (shuttingDown || pumping) {
      return;
    }
    pumping = true;
    try {
      let next: QueuedRun<EnqueueOptions> | undefined;
      while (!shuttingDown && (next = queue.shift()) !== undefined) {
        const controller = new AbortController();
        const promise: Promise<void> = executeOne(next, controller.signal).finally(() => {
          if (active?.promise === promise) {
            active = null;
          }
        });
        active = { jobId: next.jobId, controller, promise };
        await promise;
      }
    } finally {
      pumping = false;
      if (!shuttingDown && queue.length > 0) {
        pump().catch(() => undefined);
      }
    }
  };

  const abortActive = (): Promise<void> | null => {
    if (!active) {
      return null;
    }
    active.controller.abort();
    return active.promise;
  };

  const abortJob = (jobId: string): Promise<void> | null => {
    if (active?.jobId === jobId) {
      return abortActive();
    }
    const queuedIdx = queue.findIndex((run) => run.jobId === jobId);
    if (queuedIdx !== -1) {
      queue.splice(queuedIdx, 1);
    }
    return null;
  };

  return {
    enqueue: (jobId, enqueueOptions) => {
      if (shuttingDown) {
        return;
      }
      const queued = queue.find((run) => run.jobId === jobId);
      if (queued) {
        queued.options = enqueueOptions;
      } else if (!isRunning(active, jobId)) {
        queue.push({ jobId, options: enqueueOptions });
      }
      pump().catch(() => undefined);
    },
    cancel: async (jobId) => {
      await waitBounded(clock, abortJob(jobId));
      const job = await jobLedger.getById(jobId);
      if (job) {
        await onCancelled(job);
      }
    },
    shutdown: async () => {
      shuttingDown = true;
      queue.length = 0;
      await abortActive();
    },
  };
}
