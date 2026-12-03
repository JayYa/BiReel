import { downloadOutcomeTransition, downloadProgressTransition } from '../../shared/jobLifecycle.js';
import type { Clock } from '../clock.js';
import type { JobLedger } from '../jobLedger.js';
import type { JobCommand, JobPreconditions } from '../jobPreconditions.js';
import type { VideoFolders } from '../videoFolder/index.js';
import type { YtDlp } from '../ytDlp/index.js';
import { runDownloadJob } from './downloadJobRunner.js';
import { createStage, type Stage } from './stage.js';

export interface DownloadEnqueueOptions {
  mayUseInspectionSnapshot: boolean;
}

export interface DownloadStageOptions {
  jobLedger: JobLedger;
  preconditions: JobPreconditions;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  clock: Clock;
  onQueuedTranslation: (jobId: string) => void;
}

export function createDownloadStage(options: DownloadStageOptions): Stage<DownloadEnqueueOptions> {
  const { jobLedger, preconditions, ytDlp, videoFolders, clock, onQueuedTranslation } = options;

  const stage = createStage({
    name: '下载',
    jobLedger,
    clock,
    transitions: {
      begin: (job, command: JobCommand) => command(job),
      progress: downloadProgressTransition,
      settle: downloadOutcomeTransition,
    },
    runJob: (job, enqueued: DownloadEnqueueOptions, run) =>
      runDownloadJob(
        { preconditions, ytDlp, clock, videoFolders, mayUseInspectionSnapshot: enqueued.mayUseInspectionSnapshot },
        job,
        run,
      ),
    onSettled: (settled) => {
      if (settled.status === 'queued_translation') {
        onQueuedTranslation(settled.id);
      }
    },
  });

  return {
    ...stage,
    cancel: async (jobId) => {
      await stage.cancel(jobId);
      const job = await jobLedger.getById(jobId);
      if (job?.output.videoFolder) {
        await videoFolders.at(job.output).cleanupPartials();
      }
    },
  };
}
