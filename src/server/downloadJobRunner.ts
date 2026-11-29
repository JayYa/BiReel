import fs from 'node:fs/promises';
import path from 'node:path';
import type { Job, JobDownloadProgress } from '../shared/types.js';
import {
  findDownloadedSourceSubtitle,
  listExistingVideoFiles,
  removeConflictingRootSubtitles,
  removeIntermediateSubtitleFiles,
  resolveProducedVideoFile,
} from './downloadArtifacts.js';
import type { HostAdapter, YtDlpDownloadProgress } from './hostAdapter.js';
import type { JobRunContext } from './jobRunContext.js';
import { isoNow } from './clock.js';
import { JobValidationError, validateDefaultDownloadDir } from './jobValidation.js';
import { SyncedCookiesMissingError } from './syncedCookies.js';
import {
  cleanupPartFiles,
  normalizeSubtitleToSrt,
  parseYtDlpProgressLine,
  resolveVideoFolderLayout,
} from './mediaFiles.js';
import {
  buildDownloadArgs,
  formatYtDlpDownloadError,
  MP4_INCOMPATIBLE_PATTERNS,
} from './ytDlpDownload.js';

export interface DownloadJobContext extends JobRunContext {
  hostAdapter: HostAdapter;
  handOffToTranslation: (job: Job) => void;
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
      downloadProgress: {
        percent: 0,
        speedText: null,
        totalSizeText: null,
        downloadedText: null,
        etaText: null,
      },
    }),
  );
  if (!downloadingJob || !enteredDownloading || stopped()) {
    return;
  }

  let lastBroadcastAt = 0;
  let currentProgress: JobDownloadProgress = structuredClone(downloadingJob.downloadProgress);

  const handleProgress = (rawProgress: YtDlpDownloadProgress) => {
    if (stopped()) {
      return;
    }
    const parsedFromLine = rawProgress.rawLine
      ? parseYtDlpProgressLine(rawProgress.rawLine)
      : null;
    const percent = rawProgress.percent ?? parsedFromLine?.percent;
    const speedText = rawProgress.speedText ?? parsedFromLine?.speedText;
    const totalSizeText = rawProgress.totalSizeText ?? parsedFromLine?.totalSizeText;
    const downloadedText = rawProgress.downloadedText ?? parsedFromLine?.downloadedText;
    const etaText = rawProgress.etaText ?? parsedFromLine?.etaText;

    if (
      percent === undefined &&
      speedText === undefined &&
      totalSizeText === undefined &&
      downloadedText === undefined &&
      etaText === undefined
    ) {
      return;
    }

    currentProgress = {
      percent: percent !== undefined ? Math.round(percent * 10) / 10 : currentProgress.percent,
      speedText: speedText ?? currentProgress.speedText,
      totalSizeText: totalSizeText ?? currentProgress.totalSizeText,
      downloadedText: downloadedText ?? currentProgress.downloadedText,
      etaText: etaText ?? currentProgress.etaText,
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

    const outputTemplate = path.join(layout.videoFolder, `${layout.baseFileName}.%(ext)s`);
    const primaryArgs = buildDownloadArgs({
      canonicalUrl: initialJob.canonicalUrl,
      qualityHeight: initialJob.qualityHeight,
      subtitleTrack: initialJob.subtitleTrack,
      outputTemplate,
      mergeOutputFormat: 'mp4/mkv',
    });

    if (stopped()) {
      return;
    }

    let result = await ctx.hostAdapter.downloadWithYtDlp({
      args: primaryArgs,
      cwd: layout.videoFolder,
      ytDlpPath: config.binaries.ytDlpPath || undefined,
      ffmpegPath: config.binaries.ffmpegPath || undefined,
      signal,
      onProgress: handleProgress,
    });

    if (stopped()) {
      return;
    }

    if (
      result.exitCode !== 0 &&
      MP4_INCOMPATIBLE_PATTERNS.some((re) => re.test(`${result.stderr}\n${result.stdout}`))
    ) {
      const mkvFallbackArgs = buildDownloadArgs({
        canonicalUrl: initialJob.canonicalUrl,
        qualityHeight: initialJob.qualityHeight,
        subtitleTrack: initialJob.subtitleTrack,
        outputTemplate,
        mergeOutputFormat: 'mkv',
      });
      result = await ctx.hostAdapter.downloadWithYtDlp({
        args: mkvFallbackArgs,
        cwd: layout.videoFolder,
        ytDlpPath: config.binaries.ytDlpPath || undefined,
        ffmpegPath: config.binaries.ffmpegPath || undefined,
        signal,
        onProgress: handleProgress,
      });
    }

    if (stopped()) {
      return;
    }

    if (result.exitCode !== 0) {
      await ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'download_failed',
          errorMessage: formatYtDlpDownloadError(result.stderr, result.stdout),
        }),
      );
      return;
    }

    const videoFilePath = await resolveProducedVideoFile(
      layout.videoFolder,
      layout.baseFileName,
      beforeVideoFiles,
    );
    if (!videoFilePath) {
      await ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'download_failed',
          errorMessage: '下载进程已结束，但未在目标目录中找到生成的视频文件（.mp4 / .mkv）。',
        }),
      );
      return;
    }

    const finishedProgress: JobDownloadProgress = {
      ...currentProgress,
      percent: 100,
    };

    if (!initialJob.subtitleTrack) {
      await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
      await removeConflictingRootSubtitles(layout, 'none');
      if (stopped()) {
        return;
      }
      const completedAt = isoNow(ctx.clock);
      await ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'completed',
          downloadProgress: finishedProgress,
          output: {
            ...current.output,
            videoFolder: layout.videoFolder,
            baseFileName: layout.baseFileName,
            videoFilePath,
            chineseSubtitlePath: null,
            sourceSubtitlePath: null,
            bilingualSubtitlePath: null,
          },
          errorMessage: null,
          completedAt,
        }),
      );
      return;
    }

    const downloadedSourceSubtitlePath = await findDownloadedSourceSubtitle(
      layout.videoFolder,
      layout.baseFileName,
      initialJob.subtitleTrack.languageCode,
    );
    if (stopped()) {
      return;
    }
    if (!downloadedSourceSubtitlePath) {
      await ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'download_failed',
          output: {
            ...current.output,
            videoFolder: layout.videoFolder,
            baseFileName: layout.baseFileName,
            videoFilePath,
          },
          errorMessage: `未找到下载的字幕文件（${initialJob.subtitleTrack!.languageCode}），请重试或更换字幕轨道。`,
        }),
      );
      return;
    }

    const sourceSubtitleContent = await fs.readFile(downloadedSourceSubtitlePath, 'utf8');
    if (stopped()) {
      return;
    }
    const normalizedSrt = normalizeSubtitleToSrt(sourceSubtitleContent);

    if (initialJob.subtitleTrack.isChinese) {
      await fs.writeFile(layout.chineseSubtitlePath, normalizedSrt, 'utf8');
      if (path.resolve(downloadedSourceSubtitlePath) !== path.resolve(layout.chineseSubtitlePath)) {
        await fs.rm(downloadedSourceSubtitlePath, { force: true }).catch(() => {});
      }
      await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
      await removeConflictingRootSubtitles(layout, 'chinese');
      if (stopped()) {
        return;
      }

      const completedAt = isoNow(ctx.clock);
      await ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'completed',
          downloadProgress: finishedProgress,
          output: {
            ...current.output,
            videoFolder: layout.videoFolder,
            baseFileName: layout.baseFileName,
            videoFilePath,
            chineseSubtitlePath: layout.chineseSubtitlePath,
            sourceSubtitlePath: null,
            bilingualSubtitlePath: null,
          },
          errorMessage: null,
          completedAt,
        }),
      );
      return;
    }

    const sourceSubtitlePath = layout.sourceSubtitlePath!;
    await fs.mkdir(layout.sourceSubtitlesDir, { recursive: true });
    await fs.writeFile(sourceSubtitlePath, normalizedSrt, 'utf8');
    await fs.rm(downloadedSourceSubtitlePath, { force: true }).catch(() => {});
    await removeIntermediateSubtitleFiles(layout.videoFolder, layout.baseFileName);
    await removeConflictingRootSubtitles(layout, 'none');
    if (stopped()) {
      return;
    }

    const { job: queuedForTranslationJob, updated: queuedForTranslation } =
      await ctx.updateJobIf(
        initialJob.id,
        (current) => current.status === 'downloading',
        (current) => ({
          ...current,
          status: 'queued_translation',
          downloadProgress: finishedProgress,
          output: {
            ...current.output,
            videoFolder: layout.videoFolder,
            baseFileName: layout.baseFileName,
            videoFilePath,
            chineseSubtitlePath: null,
            sourceSubtitlePath,
            bilingualSubtitlePath: null,
          },
          errorMessage: null,
        }),
      );

    if (queuedForTranslationJob && queuedForTranslation && !ctx.isShuttingDown()) {
      ctx.handOffToTranslation(queuedForTranslationJob);
    }
  } catch (err) {
    if (stopped()) {
      return;
    }
    const message =
      err instanceof JobValidationError || err instanceof SyncedCookiesMissingError
        ? err.message
        : formatYtDlpDownloadError('', '', err instanceof Error ? err.message : String(err));
    await ctx.updateJobIf(
      initialJob.id,
      (current) => current.status === 'downloading',
      (current) => ({
        ...current,
        status: 'download_failed',
        errorMessage: message,
      }),
    );
  } finally {
    if (signal.aborted && !ctx.isShuttingDown() && activeVideoFolder) {
      await cleanupPartFiles(activeVideoFolder, ctx.clock);
    }
  }
}
