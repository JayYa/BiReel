import {
  beginInspectionTransition,
  inspectionOutcomeTransition,
  type InspectionOutcome,
  cancelInspectionTransition,
  cancelTransition,
  type JobCommandRejection,
} from '../../../shared/jobLifecycle.js';
import type { Clock } from '../../clock.js';
import type { JobLedger, JobLedgerWrite } from '../jobLedger.js';
import type { ConfigReader, JobPreconditions } from '../jobPreconditions.js';
import type { SubtitleFontFiles } from '../../subtitles/index.js';
import type { VideoFolders } from '../../videoFolder/index.js';
import { YtDlpError, type YtDlp } from '../../ytDlp/index.js';
import { downloadStageDefinition, type DownloadEnqueueOptions } from './downloadStage.js';
import { createStage } from './stage.js';
import { translationStageDefinition } from './translationStage.js';

export type { DownloadEnqueueOptions } from './downloadStage.js';

export interface JobPipelineOptions {
  jobLedger: JobLedger;
  settingsStore: ConfigReader;
  preconditions: JobPreconditions;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  clock: Clock;
  loadSubtitleFonts: () => Promise<SubtitleFontFiles>;
}

export interface JobPipeline {
  enqueueInspection(jobId: string): void;
  enqueueDownload(jobId: string, options: DownloadEnqueueOptions): void;
  enqueueTranslation(jobId: string): void;
  cancel(jobId: string): Promise<JobLedgerWrite<JobCommandRejection>>;
  shutdown(): Promise<void>;
}

export function createJobPipeline(options: JobPipelineOptions): JobPipeline {
  const { jobLedger, settingsStore, preconditions, ytDlp, videoFolders, clock, loadSubtitleFonts } = options;
  const cancelling = new Map<string, number>();
  const heldHandOffs = new Set<string>();

  const inspectionStage = createStage<void, never, InspectionOutcome>(
    {
      name: '解析',
      concurrency: 3,
      runningStatus: 'inspecting',
      begin: async () => beginInspectionTransition,
      transitions: { settle: inspectionOutcomeTransition },
      work: async (job, { signal }) => ({
        video: await ytDlp.inspect(job.originalUrl ?? job.canonicalUrl, { signal }),
      }),
      failureOutcome: (err) => ({
        errorMessage: err instanceof Error ? err.message : String(err),
        failure: err instanceof YtDlpError ? err.failure : undefined,
      }),
      onCancelled: async () => {},
    },
    { jobLedger, clock, onSettled: () => {} },
  );
  const translationStage = createStage(
    translationStageDefinition({ settingsStore, preconditions, clock, videoFolders, loadSubtitleFonts }),
    { jobLedger, clock, onSettled: () => {} },
  );
  const downloadStage = createStage(downloadStageDefinition({ preconditions, ytDlp, videoFolders, clock }), {
    jobLedger,
    clock,
    onSettled: (settled) => {
      if (settled.status !== 'queued_translation') {
        return;
      }
      if (cancelling.has(settled.id)) {
        heldHandOffs.add(settled.id);
        return;
      }
      translationStage.enqueue(settled.id);
    },
  });

  return {
    enqueueInspection: (jobId) => inspectionStage.enqueue(jobId),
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
      if (cancelInspectionTransition(current).ok) {
        await inspectionStage.cancel(jobId);
        return jobLedger.remove(jobId, cancelInspectionTransition);
      }
      const precheck = cancelTransition(current);
      if (!precheck.ok) {
        return { kind: 'rejected', rejection: precheck };
      }
      cancelling.set(jobId, (cancelling.get(jobId) ?? 0) + 1);
      let written: JobLedgerWrite<JobCommandRejection> | null = null;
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
      await Promise.all([inspectionStage.shutdown(), downloadStage.shutdown(), translationStage.shutdown()]);
    },
  };
}
