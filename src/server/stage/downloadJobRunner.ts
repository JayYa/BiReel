import type { BeginDownloadFacts, DownloadOutcome, VideoFolderResolver } from '../../shared/jobLifecycle.js';
import type { Job, JobDownloadProgress } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { SettingsStore } from '../settingsStore.js';
import type { StageRun } from './stageRun.js';
import { checkDefaultDownloadDir } from '../jobValidation.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { YtDlpError, type YtDlp, type YtDlpProgress } from '../ytDlp/index.js';

export interface DownloadJobContext {
  settingsStore: SettingsStore;
  ytDlp: YtDlp;
  clock: Clock;
  videoFolders: VideoFolders;
  mayUseInspectionSnapshot: boolean;
}

export type DownloadStageRun = StageRun<
  [facts: BeginDownloadFacts, resolveLayout: VideoFolderResolver],
  JobDownloadProgress,
  DownloadOutcome
>;

function failureMessage(err: unknown): string {
  return `下载失败：${err instanceof Error ? err.message : String(err)}`;
}

async function gatherDownloadFacts(settingsStore: SettingsStore): Promise<BeginDownloadFacts> {
  try {
    const config = await settingsStore.getConfig();
    return { downloadDir: await checkDefaultDownloadDir(config.defaultDownloadDir) };
  } catch (err) {
    return { downloadDir: { ok: false, message: failureMessage(err) } };
  }
}

export async function runDownloadJob(ctx: DownloadJobContext, initialJob: Job, run: DownloadStageRun): Promise<void> {
  const facts = await gatherDownloadFacts(ctx.settingsStore);
  const downloadingJob = await run.begin(facts, (downloadDir) => ctx.videoFolders.locate(downloadDir, initialJob));
  if (downloadingJob?.status !== 'downloading') {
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
    const shouldPush = now - lastBroadcastAt >= 80 || currentProgress.percent === 100 || lastBroadcastAt === 0;
    if (shouldPush) {
      lastBroadcastAt = now;
      run.progress(structuredClone(currentProgress));
    }
  };

  try {
    const folder = ctx.videoFolders.at(downloadingJob.output);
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
          inspectionSnapshotVideoId: ctx.mayUseInspectionSnapshot ? initialJob.videoId : null,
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
    await run.settle({
      kind: 'failed',
      errorMessage: err instanceof YtDlpError ? err.message : failureMessage(err),
      produced: null,
    });
  }
}
