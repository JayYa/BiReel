import {
  beginDownloadTransition,
  downloadOutcomeTransition,
  downloadProgressTransition,
} from '../../shared/jobLifecycle.js';
import type { Job } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import type { SettingsStore } from '../settingsStore.js';
import type { VideoFolders } from '../videoFolder/index.js';
import type { YtDlp } from '../ytDlp/index.js';
import { runDownloadJob } from './downloadJobRunner.js';
import { CANCEL_WAIT_MS, SerialJobQueue, waitBounded } from './serialJobQueue.js';
import { createStageRun } from './stageRun.js';
import type { TranslationStage } from './translationStage.js';

export interface DownloadEnqueueOptions {
  mayUseInspectionSnapshot: boolean;
}

export interface DownloadStageOptions {
  jobLedger: JobLedger;
  settingsStore: SettingsStore;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  clock: Clock;
  translationStage: TranslationStage;
}

export interface DownloadStage {
  enqueue(jobId: string, options: DownloadEnqueueOptions): void;
  abort(jobId: string): void;
  cancel(job: Job): Promise<void>;
  shutdown(): Promise<void>;
}

export function createDownloadStage(options: DownloadStageOptions): DownloadStage {
  const { jobLedger, settingsStore, ytDlp, videoFolders, clock, translationStage } = options;
  let shuttingDown = false;
  const isShuttingDown = () => shuttingDown;

  const queue = new SerialJobQueue<DownloadEnqueueOptions>({
    isShuttingDown,
    loadJob: (jobId) => jobLedger.getById(jobId),
    runJob: (job, enqueued, signal) =>
      runDownloadJob(
        {
          settingsStore,
          ytDlp,
          clock,
          videoFolders,
          mayUseInspectionSnapshot: enqueued.mayUseInspectionSnapshot,
        },
        job,
        createStageRun({
          jobId: job.id,
          signal,
          isShuttingDown,
          clock,
          jobLedger,
          transitions: {
            begin: beginDownloadTransition,
            progress: downloadProgressTransition,
            settle: downloadOutcomeTransition,
          },
          onSettled: (settled) => {
            if (settled.status === 'queued_translation' && !shuttingDown) {
              translationStage.enqueue(settled.id);
            }
          },
        }),
      ),
    onRunError: (jobId, err) => {
      console.error(`[BiReel] 下载任务 ${jobId} 运行出错：`, err);
    },
  });

  return {
    enqueue: (jobId, enqueueOptions) => {
      queue.enqueue(jobId, enqueueOptions);
    },
    abort: (jobId) => {
      queue.abort(jobId);
    },
    cancel: async (job) => {
      const active = queue.getActivePromise(job.id);
      queue.abort(job.id);
      await waitBounded(clock, active, CANCEL_WAIT_MS);
      const { output } = (await jobLedger.getById(job.id)) ?? job;
      if (output.videoFolder) {
        await videoFolders.at(output).cleanupPartials();
      }
    },
    shutdown: async () => {
      shuttingDown = true;
      await queue.shutdown()?.catch(() => {});
    },
  };
}
