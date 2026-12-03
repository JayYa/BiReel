import type { JobTransition } from '../../shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import { CANCEL_WAIT_MS, SerialJobQueue, waitBounded } from './serialJobQueue.js';
import { createStageRun, type StageRun, type StageTransitions } from './stageRun.js';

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

export interface StageDefinition<EnqueueOptions, Progress, Outcome> {
  name: string;
  runningStatus: Extract<JobStatus, 'downloading' | 'translating'>;
  transitions: StageTransitions<Progress, Outcome>;
  begin(job: Job): Promise<(current: Job) => JobTransition>;
  work(job: Job, handle: StageWorkHandle<Progress>, options: EnqueueOptions): Promise<Outcome | 'stopped'>;
  failureOutcome(err: unknown): Outcome;
  onCancelled?: (job: Job) => Promise<void>;
}

export interface StageOptions {
  jobLedger: JobLedger;
  clock: Clock;
  onSettled: (job: Job) => void;
}

async function runStage<EnqueueOptions, Progress, Outcome>(
  definition: StageDefinition<EnqueueOptions, Progress, Outcome>,
  initialJob: Job,
  options: EnqueueOptions,
  run: StageRun<Progress, Outcome>,
): Promise<void> {
  const running = await run.begin(await definition.begin(initialJob));
  if (running?.status !== definition.runningStatus) {
    return;
  }
  const handle: StageWorkHandle<Progress> = {
    signal: run.signal,
    stopped: () => run.stopped(),
    progress: (progress) => {
      run.progress(progress);
    },
  };
  let outcome: Outcome | 'stopped';
  try {
    outcome = await definition.work(running, handle, options);
  } catch (err) {
    if (run.stopped()) {
      return;
    }
    outcome = definition.failureOutcome(err);
  }
  if (outcome === 'stopped' || run.stopped()) {
    return;
  }
  await run.settle(outcome);
}

export function createStage<EnqueueOptions, Progress, Outcome>(
  definition: StageDefinition<EnqueueOptions, Progress, Outcome>,
  options: StageOptions,
): Stage<EnqueueOptions> {
  const { name, transitions, onCancelled } = definition;
  const { jobLedger, clock, onSettled } = options;
  let shuttingDown = false;
  const isShuttingDown = () => shuttingDown;

  const queue = new SerialJobQueue<EnqueueOptions>({
    isShuttingDown,
    loadJob: (jobId) => jobLedger.getById(jobId),
    runJob: (job, enqueued, signal) =>
      runStage(
        definition,
        job,
        enqueued,
        createStageRun({
          jobId: job.id,
          signal,
          isShuttingDown,
          clock,
          jobLedger,
          transitions,
          onSettled: (settled) => {
            if (!shuttingDown) {
              onSettled(settled);
            }
          },
        }),
      ),
    onRunError: (jobId, err) => {
      console.error(`[BiReel] ${name}任务 ${jobId} 运行出错：`, err);
    },
  });

  return {
    enqueue: (jobId, enqueueOptions) => {
      queue.enqueue(jobId, enqueueOptions);
    },
    cancel: async (jobId) => {
      const active = queue.getActivePromise(jobId);
      queue.abort(jobId);
      await waitBounded(clock, active, CANCEL_WAIT_MS);
      if (!onCancelled) {
        return;
      }
      const job = await jobLedger.getById(jobId);
      if (job) {
        await onCancelled(job);
      }
    },
    shutdown: async () => {
      shuttingDown = true;
      await queue.shutdown()?.catch(() => {});
    },
  };
}
