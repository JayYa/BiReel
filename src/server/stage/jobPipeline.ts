import { cancelTransition, type JobLifecycleRejection } from '../../shared/jobLifecycle.js';
import type { Clock } from '../clock.js';
import type { JobLedger, JobLedgerWrite } from '../jobLedger.js';
import { createJobPreconditions } from '../jobPreconditions.js';
import type { SettingsStore } from '../settingsStore.js';
import type { VideoFolders } from '../videoFolder/index.js';
import type { YtDlp } from '../ytDlp/index.js';
import { createDownloadStage, type DownloadEnqueueOptions } from './downloadStage.js';
import { createTranslationStage } from './translationStage.js';

export type { DownloadEnqueueOptions } from './downloadStage.js';

export interface JobPipelineOptions {
  jobLedger: JobLedger;
  settingsStore: SettingsStore;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  clock: Clock;
}

export interface JobPipeline {
  enqueueDownload(jobId: string, options: DownloadEnqueueOptions): void;
  enqueueTranslation(jobId: string): void;
  cancel(jobId: string): Promise<JobLedgerWrite<JobLifecycleRejection>>;
  shutdown(): Promise<void>;
}

export function createJobPipeline(options: JobPipelineOptions): JobPipeline {
  const { jobLedger, settingsStore, ytDlp, videoFolders, clock } = options;
  const cancelling = new Map<string, number>();
  const heldHandOffs = new Set<string>();

  const preconditions = createJobPreconditions({ settingsStore, videoFolders });
  const translationStage = createTranslationStage({ jobLedger, settingsStore, preconditions, videoFolders, clock });
  const downloadStage = createDownloadStage({
    jobLedger,
    settingsStore,
    ytDlp,
    videoFolders,
    clock,
    onQueuedTranslation: (jobId) => {
      if (cancelling.has(jobId)) {
        heldHandOffs.add(jobId);
        return;
      }
      translationStage.enqueue(jobId);
    },
  });

  return {
    enqueueDownload: (jobId, enqueueOptions) => {
      downloadStage.enqueue(jobId, enqueueOptions);
    },
    enqueueTranslation: (jobId) => {
      translationStage.enqueue(jobId);
    },
    cancel: async (jobId) => {
      const current = await jobLedger.getById(jobId);
      if (!current) {
        return { kind: 'not_found' };
      }
      const precheck = cancelTransition(current);
      if (!precheck.ok) {
        return { kind: 'rejected', rejection: precheck };
      }
      cancelling.set(jobId, (cancelling.get(jobId) ?? 0) + 1);
      let written: JobLedgerWrite<JobLifecycleRejection> | null = null;
      try {
        await Promise.all([downloadStage.cancel(jobId), translationStage.cancel(jobId)]);
        written = await jobLedger.transition(jobId, cancelTransition);
        return written;
      } finally {
        const remaining = (cancelling.get(jobId) ?? 1) - 1;
        if (remaining > 0) {
          cancelling.set(jobId, remaining);
        } else {
          cancelling.delete(jobId);
          if (heldHandOffs.delete(jobId) && written?.kind !== 'applied') {
            translationStage.enqueue(jobId);
          }
        }
      }
    },
    shutdown: async () => {
      await Promise.all([downloadStage.shutdown(), translationStage.shutdown()]);
    },
  };
}
