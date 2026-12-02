import {
  beginTranslationTransition,
  translationOutcomeTransition,
  translationProgressTransition,
} from '../../shared/jobLifecycle.js';
import type { Job } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import type { SettingsStore } from '../settingsStore.js';
import type { TranslationPipelineOptions } from '../subtitleTranslator.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { CANCEL_WAIT_MS, SerialJobQueue, waitBounded } from './serialJobQueue.js';
import { createStageRun } from './stageRun.js';
import { runTranslationJob } from './translationJobRunner.js';

export interface TranslationStageOptions {
  jobLedger: JobLedger;
  settingsStore: SettingsStore;
  videoFolders: VideoFolders;
  clock: Clock;
  translationOptions: TranslationPipelineOptions;
}

export interface TranslationStage {
  enqueue(jobId: string): void;
  abort(jobId: string): void;
  cancel(job: Job): Promise<void>;
  shutdown(): Promise<void>;
}

export function createTranslationStage(options: TranslationStageOptions): TranslationStage {
  const { jobLedger, settingsStore, videoFolders, clock, translationOptions } = options;
  let shuttingDown = false;
  const isShuttingDown = () => shuttingDown;

  const queue = new SerialJobQueue<null>({
    isShuttingDown,
    loadJob: (jobId) => jobLedger.getById(jobId),
    runJob: (job, _enqueued, signal) =>
      runTranslationJob(
        { settingsStore, clock, videoFolders, translationOptions },
        job,
        createStageRun({
          jobId: job.id,
          signal,
          isShuttingDown,
          clock,
          jobLedger,
          transitions: {
            begin: beginTranslationTransition,
            progress: translationProgressTransition,
            settle: translationOutcomeTransition,
          },
          onSettled: () => {},
        }),
      ),
    onRunError: (jobId, err) => {
      console.error(`[BiReel] 翻译任务 ${jobId} 运行出错：`, err);
    },
  });

  return {
    enqueue: (jobId) => {
      queue.enqueue(jobId, null);
    },
    abort: (jobId) => {
      queue.abort(jobId);
    },
    cancel: async (job) => {
      const active = queue.getActivePromise(job.id);
      queue.abort(job.id);
      await waitBounded(clock, active, CANCEL_WAIT_MS);
    },
    shutdown: async () => {
      shuttingDown = true;
      await queue.shutdown()?.catch(() => {});
    },
  };
}
