import { type ErrorNotice, errorNoticeForCode } from './apiErrors.js';
import type {
  DownloadSelection,
  Job,
  JobDownloadProgress,
  JobOutputFiles,
  JobStatus,
  JobTranslationProgress,
  SourceVideo,
  SubtitleTrack,
  YtDlpFailure,
} from './types.js';

export type { JobCommandErrorCode } from './apiErrors.js';

import {
  ok,
  reject,
  rejectStage,
  type JobCommandRejection,
  type JobTransition,
  type StageTransition,
} from './jobTransition.js';
export type { JobCommandRejection, JobTransition, StageTransition } from './jobTransition.js';
import { previewExport } from './exportLifecycle.js';
export type JobCheck = { ok: true } | JobCommandRejection;
export type DownloadDirCheck = { ok: true; path: string } | { ok: false; message: string };

export interface JobCommandFacts {
  translationConfigured: boolean;
  downloadDir: DownloadDirCheck;
  sourceSubtitleOnDisk: boolean;
  videoFolderOnDisk: boolean;
  videoFolderInUse: boolean;
}

export type DownloadFacts = Pick<JobCommandFacts, 'translationConfigured' | 'downloadDir'>;
export type BeginDownloadFacts = Pick<JobCommandFacts, 'downloadDir'>;
export type VideoFolderResolver = (downloadDir: string) => VideoFolderLocation;
export type RetryTranslationFacts = Pick<JobCommandFacts, 'translationConfigured' | 'sourceSubtitleOnDisk'>;
export type BeginTranslationFacts = RetryTranslationFacts;
export type OpenVideoFolderFacts = Pick<JobCommandFacts, 'videoFolderOnDisk'>;
export type DeleteFacts = Pick<JobCommandFacts, 'videoFolderInUse'>;

export interface FactsUnavailable {
  unavailable: string;
}

export interface VideoFolderLocation {
  videoFolder: string;
  baseFileName: string;
}

export const ACTIVE_JOB_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>([
  'queued_inspection',
  'inspecting',
  'queued_download',
  'downloading',
  'queued_export',
  'exporting',
  'queued_translation',
  'translating',
]);

export const SOURCE_SUBTITLE_MISSING_MESSAGE =
  '未找到本地原始字幕（Source Subtitle）文件，请点击「重试下载」重新获取视频与字幕。';

export function downloadFailedMessage(reason: string): string {
  return `下载失败：${reason}`;
}

export function isActiveJob(job: Job): boolean {
  return ACTIVE_JOB_STATUSES.has(job.status);
}

const missingDeepSeekKey = (action: string) =>
  reject(
    'MISSING_DEEPSEEK_API_KEY',
    `尚未配置 DeepSeek API Key，${action}。请先前往「设置」页填写并保存 DeepSeek API Key。`,
  );

export function emptyJobOutput(layout: VideoFolderLocation): JobOutputFiles {
  return {
    videoFolder: layout.videoFolder,
    baseFileName: layout.baseFileName,
    videoFilePath: null,
    chineseSubtitlePath: null,
    sourceSubtitlePath: null,
    bilingualSubtitlePath: null,
    exportVideoPath: null,
  };
}

export function emptyDownloadProgress(): JobDownloadProgress {
  return { percent: null, speedText: null, totalSizeText: null, downloadedText: null, etaText: null };
}

export function cancelInspectionTransition(job: Job): JobTransition {
  return job.status === 'queued_inspection' || job.status === 'inspecting'
    ? ok(job)
    : reject('JOB_NOT_CANCELLABLE', '当前解析已结束，无法取消。');
}

export function cancelTransition(job: Job): JobTransition {
  if (cancelInspectionTransition(job).ok) return reject('JOB_NOT_CANCELLABLE', '当前无法取消解析任务。');
  if (job.status === 'queued_export' || job.status === 'exporting')
    return ok({ ...job, status: 'completed', exportProgress: null, errorMessage: null });
  if (!isActiveJob(job)) return reject('JOB_NOT_CANCELLABLE', '当前任务已结束，无法取消。');
  return ok({ ...job, status: 'cancelled', errorMessage: null });
}

export function interruptedRecoveryTransition(job: Job): Job | null {
  if (!isActiveJob(job)) return null;
  if (job.status === 'queued_export' || job.status === 'exporting')
    return {
      ...job,
      status: 'export_failed',
      exportProgress: null,
      errorMessage: '服务重启导致导出中断，可重试导出。',
    };
  if (job.status === 'queued_inspection' || job.status === 'inspecting') {
    return { ...job, status: 'inspection_failed', errorMessage: '服务重启导致解析中断，可重试解析' };
  }
  if (job.status === 'queued_download' || job.status === 'downloading') {
    return { ...job, status: 'download_failed', errorMessage: '服务重启导致下载中断，可重试下载' };
  }
  return { ...job, status: 'translation_failed', errorMessage: '服务重启导致翻译中断，可仅重试翻译' };
}

export function deleteTransition(job: Job, facts: DeleteFacts): JobTransition {
  if (isActiveJob(job)) return reject('JOB_IS_ACTIVE', '进行中的任务无法直接删除，请先点击「取消」中止任务后再删除。');
  if (facts.videoFolderInUse) {
    return reject('VIDEO_FOLDER_IN_USE', '该本地文件夹正被另一个进行中的任务使用，请先取消该任务后再删除文件夹。');
  }
  return ok(job);
}

export function translationKeyCheck(
  subtitleTrack: SubtitleTrack | null,
  translationConfigured: boolean,
): JobCommandRejection | null {
  return subtitleTrack && !subtitleTrack.isChinese && !translationConfigured
    ? missingDeepSeekKey('无法翻译非中文字幕')
    : null;
}

function downloadPreconditions(
  subtitleTrack: SubtitleTrack | null,
  facts: DownloadFacts,
  resolveLayout: VideoFolderResolver,
): { ok: true; layout: VideoFolderLocation } | JobCommandRejection {
  const missingKey = translationKeyCheck(subtitleTrack, facts.translationConfigured);
  if (missingKey) return missingKey;
  if (!facts.downloadDir.ok) return reject('INVALID_DOWNLOAD_DIR', facts.downloadDir.message);
  return { ok: true, layout: resolveLayout(facts.downloadDir.path) };
}

export function isInspectionStatus(status: JobStatus): boolean {
  return (
    status === 'queued_inspection' ||
    status === 'inspecting' ||
    status === 'inspected' ||
    status === 'inspection_failed'
  );
}

export function inspectionForVideo(jobs: readonly Job[], videoId: string): Job | undefined {
  const matches = jobs.filter((job) => job.videoId === videoId && isInspectionStatus(job.status));
  return matches.find((job) => job.status !== 'inspection_failed') ?? matches[0];
}

export type InspectionDecision =
  | { kind: 'create' | 'existing' | 'retry'; job: Job }
  | { kind: 'rejected'; rejection: JobCommandRejection };

export function submitInspection(
  jobs: readonly Job[],
  id: string,
  now: string,
  url: Pick<SourceVideo, 'videoId' | 'canonicalUrl' | 'originalUrl'>,
): InspectionDecision {
  const existing = inspectionForVideo(jobs, url.videoId);
  if (!existing) {
    return {
      kind: 'create',
      job: {
        id,
        videoId: url.videoId,
        canonicalUrl: url.canonicalUrl,
        originalUrl: url.originalUrl,
        title: url.videoId,
        channel: null,
        thumbnailUrl: null,
        durationSeconds: null,
        durationText: '未知时长',
        qualityHeight: 0,
        qualityLabel: '',
        orientation: 'landscape',
        subtitleTrack: null,
        status: 'queued_inspection',
        downloadProgress: emptyDownloadProgress(),
        translationProgress: null,
        exportProgress: null,
        output: emptyJobOutput({ videoFolder: '', baseFileName: '' }),
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        revision: 0,
      },
    };
  }
  if (existing.status !== 'inspection_failed') return { kind: 'existing', job: existing };
  const retry = retryInspectionTransition(existing);
  return retry.ok
    ? { kind: 'retry', job: { ...retry.job, originalUrl: url.originalUrl } }
    : { kind: 'rejected', rejection: retry };
}

export function retryInspectionTransition(job: Job): JobTransition {
  if (job.status !== 'inspection_failed') {
    return reject('JOB_RETRY_INSPECTION_NOT_ALLOWED', '仅支持对「解析失败」的任务重试解析。');
  }
  return ok({ ...job, status: 'queued_inspection', errorMessage: null, inspectionFailure: undefined });
}

export function beginInspectionTransition(job: Job): StageTransition {
  if (job.status !== 'queued_inspection') return rejectStage('JOB_NOT_QUEUED_FOR_INSPECTION', '任务已不在解析队列中。');
  return ok({ ...job, status: 'inspecting' });
}

export type InspectionOutcome = { video: SourceVideo } | { errorMessage: string; failure: YtDlpFailure | undefined };

export function inspectionOutcomeTransition(job: Job, outcome: InspectionOutcome): StageTransition {
  if (job.status !== 'inspecting') return rejectStage('JOB_NOT_INSPECTING', '任务已不在解析中。');
  if ('errorMessage' in outcome) {
    return ok({
      ...job,
      status: 'inspection_failed',
      errorMessage: outcome.errorMessage,
      inspectionFailure: outcome.failure,
    });
  }
  const { title, channel, thumbnailUrl, durationSeconds, durationText } = outcome.video;
  return ok({
    ...job,
    status: 'inspected',
    title,
    channel,
    thumbnailUrl,
    durationSeconds,
    durationText,
    sourceVideo: outcome.video,
  });
}

export function inspectedVideo(job: Job): { ok: true; video: SourceVideo } | JobCommandRejection {
  if (job.status !== 'inspected' || !job.sourceVideo) return reject('JOB_CHANGED', '请在解析完成后开始下载。');
  return { ok: true, video: job.sourceVideo };
}

export function startDownloadTransition(
  job: Job,
  request: DownloadSelection,
  facts: DownloadFacts,
  resolveLayout: VideoFolderResolver,
): JobTransition {
  const inspected = inspectedVideo(job);
  if (!inspected.ok) return inspected;
  const ready = downloadPreconditions(request.subtitleTrack, facts, resolveLayout);
  if (!ready.ok) return ready;
  const { video } = inspected;
  return ok({
    ...job,
    videoId: video.videoId,
    canonicalUrl: video.canonicalUrl,
    title: video.title,
    channel: video.channel ?? null,
    thumbnailUrl: video.thumbnailUrl ?? null,
    durationSeconds: video.durationSeconds ?? null,
    durationText: video.durationText || '未知时长',
    qualityHeight: request.qualityHeight,
    qualityLabel: `${request.qualityHeight}p`,
    orientation: video.qualities.find((q) => q.height === request.qualityHeight)?.orientation ?? 'landscape',
    subtitleTrack: request.subtitleTrack,
    status: 'queued_download',
    downloadProgress: emptyDownloadProgress(),
    translationProgress: null,
    exportProgress: null,
    output: emptyJobOutput(ready.layout),
    errorMessage: null,
    completedAt: null,
  });
}

export function retryDownloadTransition(
  job: Job,
  facts: DownloadFacts,
  resolveLayout: VideoFolderResolver,
): JobTransition {
  if (job.status !== 'download_failed' && job.status !== 'cancelled') {
    return reject('JOB_RETRY_DOWNLOAD_NOT_ALLOWED', '仅支持对「下载失败」或「已取消」的任务重试下载。');
  }
  const ready = downloadPreconditions(job.subtitleTrack, facts, resolveLayout);
  if (!ready.ok) return ready;
  return ok({
    ...job,
    status: 'queued_download',
    exportProgress: null,
    errorMessage: null,
    completedAt: null,
    downloadProgress: emptyDownloadProgress(),
    translationProgress: null,
    output: emptyJobOutput(ready.layout),
  });
}

function translationPreconditions(job: Job, facts: RetryTranslationFacts, blockedAction: string): JobCheck {
  if (!job.subtitleTrack || job.subtitleTrack.isChinese) {
    return reject('TRANSLATION_NOT_APPLICABLE', '该任务未选择非中文字幕，无需执行翻译。');
  }
  if (!facts.translationConfigured) return missingDeepSeekKey(blockedAction);
  if (!job.output.sourceSubtitlePath || !facts.sourceSubtitleOnDisk) {
    return reject('SOURCE_SUBTITLE_MISSING', SOURCE_SUBTITLE_MISSING_MESSAGE);
  }
  return { ok: true };
}

export function retryTranslationTransition(job: Job, facts: RetryTranslationFacts): JobTransition {
  if (isActiveJob(job)) return reject('JOB_IS_ACTIVE', '任务正在进行中，无法重试翻译。');
  const ready = translationPreconditions(job, facts, '无法重试翻译');
  if (!ready.ok) return ready;
  return ok({
    ...job,
    status: 'queued_translation',
    errorMessage: null,
    completedAt: null,
    translationProgress: null,
    exportProgress: null,
    output: { ...job.output, exportVideoPath: null },
  });
}

export function beginDownloadTransition(
  job: Job,
  facts: BeginDownloadFacts | FactsUnavailable,
  resolveLayout: VideoFolderResolver,
): StageTransition {
  if (job.status !== 'queued_download') {
    return rejectStage('JOB_NOT_QUEUED_FOR_DOWNLOAD', '任务已不在下载队列中，不再开始下载。');
  }
  if ('unavailable' in facts) {
    return ok({ ...job, status: 'download_failed', errorMessage: downloadFailedMessage(facts.unavailable) });
  }
  if (!facts.downloadDir.ok) {
    return ok({ ...job, status: 'download_failed', errorMessage: facts.downloadDir.message });
  }
  return ok({
    ...job,
    status: 'downloading',
    errorMessage: null,
    downloadProgress: { ...emptyDownloadProgress(), percent: 0 },
    output: emptyJobOutput(resolveLayout(facts.downloadDir.path)),
  });
}

export function downloadProgressTransition(job: Job, downloadProgress: JobDownloadProgress): StageTransition {
  if (job.status !== 'downloading') {
    return rejectStage('JOB_NOT_DOWNLOADING', '任务已不在下载中，下载进度不再写入。');
  }
  return ok({ ...job, downloadProgress });
}

export interface DownloadedFiles extends VideoFolderLocation {
  videoFilePath: string;
}

export type DownloadOutcome =
  | ({ kind: 'no_subtitle' } & DownloadedFiles)
  | ({ kind: 'chinese'; chineseSubtitlePath: string } & DownloadedFiles)
  | ({ kind: 'source_subtitle'; sourceSubtitlePath: string } & DownloadedFiles)
  | { kind: 'failed'; errorMessage: string; produced: DownloadedFiles | null };

export function downloadOutcomeTransition(job: Job, outcome: DownloadOutcome, now: string): StageTransition {
  if (job.status !== 'downloading') return rejectStage('JOB_NOT_DOWNLOADING', '任务已不在下载中，下载结果不再写入。');
  if (outcome.kind === 'failed') {
    return ok({
      ...job,
      status: 'download_failed',
      output: { ...job.output, ...outcome.produced },
      errorMessage: outcome.errorMessage,
    });
  }
  const queuesTranslation = outcome.kind === 'source_subtitle';
  return ok({
    ...job,
    status: queuesTranslation ? 'queued_translation' : 'completed',
    downloadProgress: { ...job.downloadProgress, percent: 100 },
    output: {
      videoFolder: outcome.videoFolder,
      baseFileName: outcome.baseFileName,
      videoFilePath: outcome.videoFilePath,
      chineseSubtitlePath: outcome.kind === 'chinese' ? outcome.chineseSubtitlePath : null,
      sourceSubtitlePath: queuesTranslation ? outcome.sourceSubtitlePath : null,
      bilingualSubtitlePath: null,
      exportVideoPath: null,
    },
    errorMessage: null,
    ...(queuesTranslation ? {} : { completedAt: now }),
  });
}

export function openVideoFolderTransition(job: Job, facts: OpenVideoFolderFacts): JobTransition {
  const { videoFolder } = job.output;
  if (videoFolder === '') return reject('VIDEO_FOLDER_NOT_FOUND', '该任务尚未生成本地文件夹。');
  if (!facts.videoFolderOnDisk) {
    return reject('VIDEO_FOLDER_NOT_FOUND', `对应的本地文件夹不存在或已被移除（${videoFolder}）。`);
  }
  return ok(job);
}

export function beginTranslationTransition(job: Job, facts: BeginTranslationFacts | FactsUnavailable): StageTransition {
  if (job.status !== 'queued_translation') {
    return rejectStage('JOB_NOT_QUEUED_FOR_TRANSLATION', '任务已不在翻译队列中，不再开始翻译。');
  }
  if ('unavailable' in facts) {
    return ok({ ...job, status: 'translation_failed', errorMessage: `翻译失败：${facts.unavailable}` });
  }
  const ready = translationPreconditions(job, facts, '无法翻译非中文字幕');
  if (!ready.ok) return ok({ ...job, status: 'translation_failed', errorMessage: ready.message });
  return ok({ ...job, status: 'translating', errorMessage: null, translationProgress: null });
}

export function translationProgressTransition(job: Job, translationProgress: JobTranslationProgress): StageTransition {
  if (job.status !== 'translating') {
    return rejectStage('JOB_NOT_TRANSLATING', '任务已不在翻译中，翻译进度不再写入。');
  }
  return ok({ ...job, translationProgress });
}

export type TranslationOutcome =
  | { kind: 'completed'; bilingualSubtitlePath: string; totalCues: number }
  | { kind: 'failed'; errorMessage: string };

export function translationOutcomeTransition(job: Job, outcome: TranslationOutcome, now: string): StageTransition {
  if (job.status !== 'translating') return rejectStage('JOB_NOT_TRANSLATING', '任务已不在翻译中，翻译结果不再写入。');
  if (outcome.kind === 'failed') {
    return ok({ ...job, status: 'translation_failed', errorMessage: outcome.errorMessage });
  }
  return ok({
    ...job,
    status: 'completed',
    translationProgress: { phase: 'translating', completedCues: outcome.totalCues, totalCues: outcome.totalCues },
    output: { ...job.output, chineseSubtitlePath: null, bilingualSubtitlePath: outcome.bilingualSubtitlePath },
    errorMessage: null,
    completedAt: now,
  });
}

type JobCommand =
  | 'export'
  | 'cancel'
  | 'retryInspection'
  | 'retryDownload'
  | 'retryTranslation'
  | 'openVideoFolder'
  | 'delete';
export type JobCommandAvailability = { disabled: false } | { disabled: true; notice: ErrorNotice };

const ENABLED: JobCommandAvailability = { disabled: false };

const missingKeyNotice = (check: JobCheck | null): ErrorNotice | null =>
  check && !check.ok && check.code === 'MISSING_DEEPSEEK_API_KEY'
    ? errorNoticeForCode(check.code, check.message)
    : null;

const retryAvailability = (check: JobCheck): JobCommandAvailability | undefined => {
  if (check.ok) return ENABLED;
  const notice = missingKeyNotice(check);
  return notice ? { disabled: true, notice } : undefined;
};

export function previewStartDownload(
  job: Pick<Job, 'sourceVideo'>,
  subtitleTrackId: string | null,
  translationConfigured: boolean,
): ErrorNotice | null {
  const track = job.sourceVideo?.subtitleTracks.find((t) => t.id === subtitleTrackId) ?? null;
  return missingKeyNotice(translationKeyCheck(track, translationConfigured));
}

export function previewJobCommands(
  job: Job,
  translationConfigured: boolean,
): Partial<Record<JobCommand, JobCommandAvailability>> {
  const facts: JobCommandFacts = {
    translationConfigured,
    downloadDir: { ok: true, path: '' },
    sourceSubtitleOnDisk: true,
    videoFolderOnDisk: true,
    videoFolderInUse: false,
  };
  const resolveLayout = () => job.output;
  const offered: Partial<Record<JobCommand, JobCommandAvailability>> = {};
  if (deleteTransition(job, facts).ok) offered.delete = ENABLED;
  if (isInspectionStatus(job.status)) {
    if (cancelInspectionTransition(job).ok) offered.cancel = ENABLED;
    if (retryInspectionTransition(job).ok) offered.retryInspection = ENABLED;
    return offered;
  }
  if (cancelTransition(job).ok) offered.cancel = ENABLED;
  if (previewExport(job)) offered.export = ENABLED;
  const retryDownload = retryAvailability(retryDownloadTransition(job, facts, resolveLayout));
  if (retryDownload) offered.retryDownload = retryDownload;
  const retryTranslation = retryAvailability(retryTranslationTransition(job, facts));
  if (retryTranslation) offered.retryTranslation = retryTranslation;
  if (openVideoFolderTransition(job, facts).ok) offered.openVideoFolder = ENABLED;
  return offered;
}
