import type { Job } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import { CANCEL_WAIT_MS, SerialJobQueue, waitBounded } from './serialJobQueue.js';
import { createStageRun, type StageRun, type StageTransitions } from './stageRun.js';

export interface Stage<EnqueueOptions> {
  enqueue(jobId: string, options: EnqueueOptions): void;
  cancel(jobId: string): Promise<void>;
  shutdown(): Promise<void>;
}

export interface StageOptions<EnqueueOptions, Progress, Outcome> {
  name: string;
  jobLedger: JobLedger;
  clock: Clock;
  transitions: StageTransitions<Progress, Outcome>;
  runJob: (job: Job, options: EnqueueOptions, run: StageRun<Progress, Outcome>) => Promise<void>;
  onSettled: (job: Job) => void;
  onCancelled?: (job: Job) => Promise<void>;
}

export function createStage<EnqueueOptions, Progress, Outcome>(
  options: StageOptions<EnqueueOptions, Progress, Outcome>,
): Stage<EnqueueOptions> {
  const { name, jobLedger, clock, transitions, runJob, onSettled, onCancelled } = options;
  let shuttingDown = false;
  const isShuttingDown = () => shuttingDown;

  const queue = new SerialJobQueue<EnqueueOptions>({
    isShuttingDown,
    loadJob: (jobId) => jobLedger.getById(jobId),
    runJob: (job, enqueued, signal) =>
      runJob(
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
