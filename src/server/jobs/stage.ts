import type { StageTransition } from '../../shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../shared/types.js';
import { isoNow, type Clock } from '../clock.js';
import type { JobLedger } from './jobLedger.js';
import type { GatheredStageTransition } from './jobPreconditions.js';

export interface Stage<EnqueueOptions> {
  enqueue(jobId: string, options: EnqueueOptions): void;
  cancel(jobId: string): Promise<void>;
  shutdown(): Promise<void>;
}

export interface StageWorkHandle<Progress> {
  readonly signal: AbortSignal;
  stopped(): boolean;
  beginPublication(): void;
  progress(progress: Progress): void;
}

export interface StageTransitions<Progress, Outcome> {
  progress: ((job: Job, progress: Progress) => StageTransition) | null;
  settle: (job: Job, outcome: Outcome, now: string) => StageTransition;
}

export interface StageDefinition<EnqueueOptions, Progress, Outcome> {
  name: string;
  concurrency: number;
  runningStatus: Extract<JobStatus, 'exporting' | 'inspecting' | 'downloading' | 'translating'>;
  transitions: StageTransitions<Progress, Outcome>;
  begin(job: Job): Promise<GatheredStageTransition>;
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

function isRunning(run: ActiveRun, jobId: string): boolean {
  return run.jobId === jobId && !run.controller.signal.aborted;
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
  const active = new Set<ActiveRun>();
  const publishing = new WeakSet<AbortSignal>();
  const concurrency = definition.concurrency;
  let shuttingDown = false;

  const runJob = async (initialJob: Job, enqueued: EnqueueOptions, signal: AbortSignal): Promise<void> => {
    let published = false;
    const stopped = () => signal.aborted && !published;
    const commit = async (transition: GatheredStageTransition): Promise<Job | null> => {
      const written = await jobLedger.transition(initialJob.id, (current) =>
        stopped() ? STAGE_STOPPED : transition(current),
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
      beginPublication: () => {
        signal.throwIfAborted();
        publishing.add(signal);
      },
      progress: (progress) => {
        const report = transitions.progress;
        if (report) commit((current) => report(current, progress)).catch(() => {});
      },
    };
    let outcome: Outcome | 'stopped';
    try {
      outcome = await definition.work(running, handle, enqueued);
      published = publishing.has(signal) && outcome !== 'stopped';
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

  const pump = (): void => {
    while (!shuttingDown && active.size < concurrency) {
      const next = queue.shift();
      if (!next) return;
      const controller = new AbortController();
      const run: ActiveRun = {
        jobId: next.jobId,
        controller,
        promise: executeOne(next, controller.signal).finally(() => {
          active.delete(run);
          pump();
        }),
      };
      active.add(run);
    }
  };

  const abortJob = (jobId: string): Promise<void> | null => {
    const current = [...active].find(
      (run) => run.jobId === jobId && (publishing.has(run.controller.signal) || !run.controller.signal.aborted),
    );
    if (current) {
      current.controller.abort();
      return publishing.has(current.controller.signal) ? current.promise : waitBounded(clock, current.promise);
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
      } else if (![...active].some((run) => isRunning(run, jobId))) {
        queue.push({ jobId, options: enqueueOptions });
      }
      pump();
    },
    cancel: async (jobId) => {
      await abortJob(jobId);
      const job = await jobLedger.getById(jobId);
      if (job) {
        await onCancelled(job);
      }
    },
    shutdown: async () => {
      shuttingDown = true;
      queue.length = 0;
      for (const run of active) run.controller.abort();
      await Promise.all([...active].map((run) => run.promise));
    },
  };
}
