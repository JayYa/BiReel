import fs from 'node:fs/promises';
import path from 'node:path';
import type { DownloadOutcome } from '../shared/jobLifecycle.js';
import type { Job, JobDownloadProgress } from '../shared/types.js';
import {
  findDownloadedSourceSubtitle,
  listExistingVideoFiles,
  removeConflictingRootSubtitles,
  removeIntermediateSubtitleFiles,
  resolveProducedVideoFile,
} from './downloadArtifacts.js';
import type { Clock } from './clock.js';
import type { SettingsStore } from './settingsStore.js';
import type { StageRun } from './stageRun.js';
import { checkDefaultDownloadDir, JobValidationError } from './jobValidation.js';
import { cleanupPartFiles, normalizeSubtitleToSrt, resolveVideoFolderLayout } from './mediaFiles.js';
import { YtDlpError, type YtDlp, type YtDlpProgress } from './ytDlp/index.js';

export interface DownloadJobContext {
  settingsStore: SettingsStore;
  ytDlp: YtDlp;
  clock: Clock;
  isShuttingDown: () => boolean;
}

export type DownloadStageRun = StageRun<[], JobDownloadProgress, DownloadOutcome>;

export async function runDownloadJob(
  ctx: DownloadJobContext,
  initialJob: Job,
  signal: AbortSignal,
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

  let activeVideoFolder = initialJob.output.videoFolder;

  try {
    const config = await ctx.settingsStore.getConfig();
    const downloadDirCheck = await checkDefaultDownloadDir(config.defaultDownloadDir);
    if (!downloadDirCheck.ok) {
      throw new JobValidationError(downloadDirCheck.message);
    }
    const downloadDir = downloadDirCheck.path;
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

    if (run.stopped()) {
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

    if (run.stopped()) {
      return;
    }

    const videoFilePath = await resolveProducedVideoFile(
      layout.videoFolder,
      layout.baseFileName,
      beforeVideoFiles,
    );
    if (!videoFilePath) {
      await run.settle({
        kind: 'failed',
        errorMessage: '下载进程已结束，但未在目标目录中找到生成的视频文件（.mp4 / .mkv）。',
        produced: null,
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
      await run.settle({ kind: 'no_subtitle', ...files });
      return;
    }

    const { subtitleTrack } = initialJob;
    const downloadedSourceSubtitlePath = await findDownloadedSourceSubtitle(
      layout.videoFolder,
      layout.baseFileName,
      subtitleTrack.languageCode,
    );
    if (run.stopped()) {
      return;
    }
    if (!downloadedSourceSubtitlePath) {
      await run.settle({
        kind: 'failed',
        errorMessage: `未找到下载的字幕文件（${subtitleTrack.languageCode}），请重试或更换字幕轨道。`,
        produced: files,
      });
      return;
    }

    const sourceSubtitleContent = await fs.readFile(downloadedSourceSubtitlePath, 'utf8');
    if (run.stopped()) {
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
      await run.settle({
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
    await run.settle({ kind: 'source_subtitle', ...files, sourceSubtitlePath });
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
    if (signal.aborted && !ctx.isShuttingDown() && activeVideoFolder) {
      await cleanupPartFiles(activeVideoFolder, ctx.clock);
    }
  }
}
