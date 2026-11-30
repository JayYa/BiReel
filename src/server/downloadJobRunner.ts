import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadOutcomeTransition, type DownloadOutcome } from '../shared/jobLifecycle.js';
import type { Job, JobDownloadProgress } from '../shared/types.js';
import {
  findDownloadedSourceSubtitle,
  listExistingVideoFiles,
  removeConflictingRootSubtitles,
  removeIntermediateSubtitleFiles,
  resolveProducedVideoFile,
} from './downloadArtifacts.js';
import type { JobRunContext } from './jobRunContext.js';
import { isoNow } from './clock.js';
import { JobValidationError, validateDefaultDownloadDir } from './jobValidation.js';
import { cleanupPartFiles, normalizeSubtitleToSrt, resolveVideoFolderLayout } from './mediaFiles.js';
import { YtDlpError, type YtDlp, type YtDlpProgress } from './ytDlp/index.js';

export interface DownloadJobContext extends JobRunContext {
  ytDlp: YtDlp;
  handOffToTranslation: (job: Job) => void;
}

export function emptyDownloadProgress(): JobDownloadProgress {
  return {
    percent: null,
    speedText: null,
    totalSizeText: null,
    downloadedText: null,
    etaText: null,
  };
}

export async function runDownloadJob(
  ctx: DownloadJobContext,
  initialJob: Job,
  signal: AbortSignal,
): Promise<void> {
  const stopped = () => ctx.isShuttingDown() || signal.aborted;
  const { job: downloadingJob, updated: enteredDownloading } = await ctx.updateJobIf(
    initialJob.id,
    (current) => current.status === 'queued_download',
    (current) => ({
      ...current,
      status: 'downloading',
      errorMessage: null,
      downloadProgress: { ...emptyDownloadProgress(), percent: 0 },
    }),
  );
  if (!downloadingJob || !enteredDownloading || stopped()) {
    return;
  }

  let lastBroadcastAt = 0;
  let currentProgress: JobDownloadProgress = structuredClone(downloadingJob.downloadProgress);

  const handleProgress = (progress: YtDlpProgress) => {
    if (stopped()) {
      return;
    }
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
      const snapshotProgress = structuredClone(currentProgress);
      void ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({ ...current, downloadProgress: snapshotProgress }),
      );
    }
  };

  let activeVideoFolder = initialJob.output.videoFolder;

  try {
    const config = await ctx.settingsStore.getConfig();
    const downloadDir = await validateDefaultDownloadDir(config.defaultDownloadDir);
    const layout = resolveVideoFolderLayout(
      downloadDir,
      initialJob.title,
      initialJob.videoId,
      initialJob.subtitleTrack,
    );
    activeVideoFolder = layout.videoFolder;

    await fs.mkdir(layout.videoFolder, { recursive: true });
    const beforeVideoFiles = await listExistingVideoFiles(layout.videoFolder, layout.baseFileName);
    if (initialJob.subtitleTrack) {
      await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
    }

    if (stopped()) {
      return;
    }

    await ctx.ytDlp.download(
      {
        url: initialJob.canonicalUrl,
        qualityHeight: initialJob.qualityHeight,
        subtitleTrack: initialJob.subtitleTrack,
        outputDir: layout.videoFolder,
        baseFileName: layout.baseFileName,
      },
      { signal, onProgress: handleProgress },
    );

    if (stopped()) {
      return;
    }

    const videoFilePath = await resolveProducedVideoFile(
      layout.videoFolder,
      layout.baseFileName,
      beforeVideoFiles,
    );
    if (!videoFilePath) {
      await applyDownloadOutcome(ctx, initialJob.id, {
        kind: 'failed',
        errorMessage: '下载进程已结束，但未在目标目录中找到生成的视频文件（.mp4 / .mkv）。',
      });
      return;
    }

    const files = {
      videoFolder: layout.videoFolder,
      baseFileName: layout.baseFileName,
      videoFilePath,
    };

    if (!initialJob.subtitleTrack) {
      await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
      await removeConflictingRootSubtitles(layout, 'none');
      if (stopped()) {
        return;
      }
      await applyDownloadOutcome(ctx, initialJob.id, { kind: 'no_subtitle', ...files });
      return;
    }

    const { subtitleTrack } = initialJob;
    const downloadedSourceSubtitlePath = await findDownloadedSourceSubtitle(
      layout.videoFolder,
      layout.baseFileName,
      subtitleTrack.languageCode,
    );
    if (stopped()) {
      return;
    }
    if (!downloadedSourceSubtitlePath) {
      await applyDownloadOutcome(ctx, initialJob.id, {
        kind: 'failed',
        errorMessage: `未找到下载的字幕文件（${subtitleTrack.languageCode}），请重试或更换字幕轨道。`,
        produced: files,
      });
      return;
    }

    const sourceSubtitleContent = await fs.readFile(downloadedSourceSubtitlePath, 'utf8');
    if (stopped()) {
      return;
    }
    const normalizedSrt = normalizeSubtitleToSrt(sourceSubtitleContent);

    const { sourceSubtitlePath } = layout;
    if (!sourceSubtitlePath) {
      await fs.writeFile(layout.chineseSubtitlePath, normalizedSrt, 'utf8');
      if (path.resolve(downloadedSourceSubtitlePath) !== path.resolve(layout.chineseSubtitlePath)) {
        await fs.rm(downloadedSourceSubtitlePath, { force: true }).catch(() => {});
      }
      await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
      await removeConflictingRootSubtitles(layout, 'chinese');
      if (stopped()) {
        return;
      }

      await applyDownloadOutcome(ctx, initialJob.id, {
        kind: 'chinese',
        ...files,
        chineseSubtitlePath: layout.chineseSubtitlePath,
      });
      return;
    }

    await fs.mkdir(layout.sourceSubtitlesDir, { recursive: true });
    await fs.writeFile(sourceSubtitlePath, normalizedSrt, 'utf8');
    await fs.rm(downloadedSourceSubtitlePath, { force: true }).catch(() => {});
    await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
    await removeConflictingRootSubtitles(layout, 'none');
    if (stopped()) {
      return;
    }

    const { job: queuedForTranslationJob, updated: queuedForTranslation } =
      await applyDownloadOutcome(ctx, initialJob.id, {
        kind: 'source_subtitle',
        ...files,
        sourceSubtitlePath,
      });

    if (queuedForTranslationJob && queuedForTranslation && !ctx.isShuttingDown()) {
      ctx.handOffToTranslation(queuedForTranslationJob);
    }
  } catch (err) {
    if (stopped()) {
      return;
    }
    const message =
      err instanceof JobValidationError || err instanceof YtDlpError
        ? err.message
        : `下载失败：${err instanceof Error ? err.message : String(err)}`;
    await applyDownloadOutcome(ctx, initialJob.id, { kind: 'failed', errorMessage: message });
  } finally {
    if (signal.aborted && !ctx.isShuttingDown() && activeVideoFolder) {
      await cleanupPartFiles(activeVideoFolder, ctx.clock);
    }
  }
}

function applyDownloadOutcome(
  ctx: JobRunContext,
  jobId: string,
  outcome: DownloadOutcome,
): Promise<{ job: Job | null; updated: boolean }> {
  const now = isoNow(ctx.clock);
  const transition = (current: Job) => downloadOutcomeTransition(current, outcome, now);
  return ctx.updateJobIf(
    jobId,
    (current) => transition(current).ok,
    (current) => {
      const result = transition(current);
      return result.ok ? result.job : current;
    },
  );
}
