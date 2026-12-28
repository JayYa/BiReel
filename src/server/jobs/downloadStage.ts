import {
  downloadFailedMessage,
  downloadOutcomeTransition,
  downloadProgressTransition,
  type DownloadOutcome,
} from '../../shared/jobLifecycle.js';
import type { JobDownloadProgress } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { YtDlpError, type YtDlp, type YtDlpProgress } from '../ytDlp/index.js';
import type { JobPreconditions } from './jobPreconditions.js';
import type { StageDefinition } from './stage.js';

export interface DownloadEnqueueOptions {
  mayUseInspectionSnapshot: boolean;
}

export interface DownloadStageDeps {
  preconditions: JobPreconditions;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  clock: Clock;
}

function failureMessage(err: unknown): string {
  return downloadFailedMessage(Error.isError(err) ? err.message : String(err));
}

export function downloadStageDefinition(
  deps: DownloadStageDeps,
): StageDefinition<DownloadEnqueueOptions, JobDownloadProgress, DownloadOutcome> {
  const { preconditions, ytDlp, videoFolders, clock } = deps;

  return {
    concurrency: 1,
    name: '下载',
    runningStatus: 'downloading',
    transitions: {
      progress: downloadProgressTransition,
      settle: downloadOutcomeTransition,
    },
    begin: (job) => preconditions.beginDownload(job),
    work: async (job, handle, enqueued) => {
      let lastBroadcastAt = 0;
      let currentProgress: JobDownloadProgress = structuredClone(job.downloadProgress);

      const handleProgress = (progress: YtDlpProgress) => {
        currentProgress = {
          ...currentProgress,
          percent: Math.round(progress.percent * 10) / 10,
          speedText: progress.speedText ?? currentProgress.speedText,
          totalSizeText: progress.totalSizeText ?? currentProgress.totalSizeText,
          etaText: progress.etaText ?? currentProgress.etaText,
        };

        const now = clock.now();
        const shouldPush = now - lastBroadcastAt >= 80 || currentProgress.percent === 100 || lastBroadcastAt === 0;
        if (shouldPush) {
          lastBroadcastAt = now;
          handle.progress(structuredClone(currentProgress));
        }
      };

      const received = await videoFolders
        .at(job.output, job.videoId)
        .receiveDownload(job.subtitleTrack, async (target) => {
          if (handle.stopped()) {
            return 'stopped';
          }
          await ytDlp.download(
            {
              url: job.canonicalUrl,
              qualityHeight: job.qualityHeight,
              subtitleTrack: job.subtitleTrack,
              outputDir: target.outputDir,
              baseFileName: target.baseFileName,
              inspectionSnapshotVideoId: enqueued.mayUseInspectionSnapshot ? job.videoId : null,
            },
            { signal: handle.signal, onProgress: handleProgress },
          );
          return handle.stopped() ? 'stopped' : 'downloaded';
        });
      return received.kind === 'stopped' ? 'stopped' : received;
    },
    failureOutcome: (err) => ({
      kind: 'failed',
      errorMessage: err instanceof YtDlpError ? err.message : failureMessage(err),
      produced: null,
    }),
    onCancelled: async (job) => {
      if (job.output.videoFolder) {
        await videoFolders.at(job.output, job.videoId).cleanupPartials();
      }
    },
  };
}
