import type { DownloadOutcome } from '../shared/jobLifecycle.js';
import type { Job, JobDownloadProgress } from '../shared/types.js';
import type { Clock } from './clock.js';
import type { SettingsStore } from './settingsStore.js';
import type { StageRun } from './stageRun.js';
import { checkDefaultDownloadDir, JobValidationError } from './jobValidation.js';
import type { VideoFolder, VideoFolders } from './videoFolder/index.js';
import { YtDlpError, type YtDlp, type YtDlpProgress } from './ytDlp/index.js';

export interface DownloadJobContext {
  settingsStore: SettingsStore;
  ytDlp: YtDlp;
  clock: Clock;
  videoFolders: VideoFolders;
  mayUseInspectionSnapshot: boolean;
}

export type DownloadStageRun = StageRun<[], JobDownloadProgress, DownloadOutcome>;

export async function runDownloadJob(
  ctx: DownloadJobContext,
  initialJob: Job,
  run: DownloadStageRun,
): Promise<void> {
  const downloadingJob = await run.begin();
  if (!downloadingJob) {
    return;
  }

  let lastBroadcastAt = 0;
  let currentProgress: JobDownloadProgress = structuredClone(downloadingJob.downloadProgress);

  const handleProgress = (progress: YtDlpProgress) => {
    currentProgress = {
      ...currentProgress,
      percent: Math.round(progress.percent * 10) / 10,
      speedText: progress.speedText ?? currentProgress.speedText,
      totalSizeText: progress.totalSizeText ?? currentProgress.totalSizeText,
      etaText: progress.etaText ?? currentProgress.etaText,
    };

    const now = ctx.clock.now();
    const shouldPush =
      now - lastBroadcastAt >= 80 ||
      currentProgress.percent === 100 ||
      lastBroadcastAt === 0;
    if (shouldPush) {
      lastBroadcastAt = now;
      run.progress(structuredClone(currentProgress));
    }
  };

  let activeFolder: VideoFolder | null = initialJob.output.videoFolder
    ? ctx.videoFolders.at(initialJob.output)
    : null;

  try {
    const config = await ctx.settingsStore.getConfig();
    const downloadDirCheck = await checkDefaultDownloadDir(config.defaultDownloadDir);
    if (!downloadDirCheck.ok) {
      throw new JobValidationError(downloadDirCheck.message);
    }
    const folder = ctx.videoFolders.at({
      ...ctx.videoFolders.locate(downloadDirCheck.path, initialJob),
      sourceSubtitlePath: null,
    });
    activeFolder = folder;

    const received = await folder.receiveDownload(initialJob.subtitleTrack, async (target) => {
      if (run.stopped()) {
        return 'stopped';
      }
      await ctx.ytDlp.download(
        {
          url: initialJob.canonicalUrl,
          qualityHeight: initialJob.qualityHeight,
          subtitleTrack: initialJob.subtitleTrack,
          outputDir: target.outputDir,
          baseFileName: target.baseFileName,
          ...(ctx.mayUseInspectionSnapshot ? { inspectionSnapshot: { videoId: initialJob.videoId } } : {}),
        },
        { signal: run.signal, onProgress: handleProgress },
      );
      return run.stopped() ? 'stopped' : 'downloaded';
    });
    if (received.kind === 'stopped') {
      return;
    }
    await run.settle(received);
  } catch (err) {
    const message =
      err instanceof JobValidationError || err instanceof YtDlpError
        ? err.message
        : `下载失败：${err instanceof Error ? err.message : String(err)}`;
    await run.settle({
      kind: 'failed',
      errorMessage: message,
      produced: null,
    });
  } finally {
    if (run.cancelled() && activeFolder) {
      await activeFolder.cleanupPartials();
    }
  }
}
