import type {
  CreateJobRequest,
  Job,
  JobDownloadProgress,
  JobOutputFiles,
  JobStatus,
  SubtitleTrack,
} from './types.js';

export type JobLifecycleErrorCode =
  | 'JOB_NOT_CANCELLABLE'
  | 'JOB_IS_ACTIVE'
  | 'JOB_NOT_DOWNLOADING'
  | 'VIDEO_FOLDER_NOT_FOUND'
  | 'TRANSLATION_NOT_APPLICABLE'
  | 'MISSING_DEEPSEEK_API_KEY'
  | 'JOB_RETRY_DOWNLOAD_NOT_ALLOWED';

export interface JobLifecycleRejection {
  ok: false;
  code: JobLifecycleErrorCode;
  message: string;
}

export type JobTransition = { ok: true; job: Job } | JobLifecycleRejection;

export const ACTIVE_JOB_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>([
  'queued_download',
  'downloading',
  'queued_translation',
  'translating',
]);

export function isActiveJob(job: Job): boolean {
  return ACTIVE_JOB_STATUSES.has(job.status);
}

function reject(code: JobLifecycleErrorCode, message: string): JobLifecycleRejection {
  return { ok: false, code, message };
}

export function cancelTransition(job: Job): JobTransition {
  if (!isActiveJob(job)) {
    return reject('JOB_NOT_CANCELLABLE', '当前任务已结束，无法取消。');
  }
  return { ok: true, job: { ...job, status: 'cancelled', errorMessage: null } };
}

export function deleteTransition(job: Job): JobTransition {
  if (isActiveJob(job)) {
    return reject(
      'JOB_IS_ACTIVE',
      '进行中的任务无法直接删除，请先点击「取消」中止任务后再删除。',
    );
  }
  return { ok: true, job };
}

function missingDeepSeekKey(blockedAction: string): JobLifecycleRejection {
  return reject(
    'MISSING_DEEPSEEK_API_KEY',
    `尚未配置 DeepSeek API Key，${blockedAction}。请先前往「设置」页填写并保存 DeepSeek API Key。`,
  );
}

export interface JobFolderLayout {
  videoFolder: string;
  baseFileName: string;
}

export function emptyJobOutput(layout: JobFolderLayout): JobOutputFiles {
  return {
    videoFolder: layout.videoFolder,
    baseFileName: layout.baseFileName,
    videoFilePath: null,
    chineseSubtitlePath: null,
    sourceSubtitlePath: null,
    bilingualSubtitlePath: null,
  };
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

export function translationKeyCheck(
  subtitleTrack: SubtitleTrack | null,
  translationConfigured: boolean,
): JobLifecycleRejection | null {
  if (subtitleTrack && !subtitleTrack.isChinese && !translationConfigured) {
    return missingDeepSeekKey('无法翻译非中文字幕');
  }
  return null;
}

export interface NewJobInput {
  id: string;
  now: string;
  request: CreateJobRequest;
  layout: JobFolderLayout;
  translationConfigured: boolean;
}

export function createJobTransition(input: NewJobInput): JobTransition {
  const { id, now, request, layout, translationConfigured } = input;
  const missingKey = translationKeyCheck(request.subtitleTrack, translationConfigured);
  if (missingKey) {
    return missingKey;
  }
  const { video } = request;
  return {
    ok: true,
    job: {
      id,
      videoId: video.videoId,
      canonicalUrl: video.canonicalUrl,
      title: video.title,
      channel: video.channel ?? null,
      thumbnailUrl: video.thumbnailUrl ?? null,
      durationSeconds: video.durationSeconds ?? null,
      durationText: video.durationText || '未知时长',
      qualityHeight: request.qualityHeight,
      qualityLabel: `${request.qualityHeight}p`,
      subtitleTrack: request.subtitleTrack,
      status: 'queued_download',
      downloadProgress: emptyDownloadProgress(),
      translationProgress: null,
      output: emptyJobOutput(layout),
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    },
  };
}

export function canRetryDownload(job: Job): boolean {
  return job.status === 'download_failed' || job.status === 'cancelled';
}

export function retryDownloadTransition(
  job: Job,
  options: { layout: JobFolderLayout; translationConfigured: boolean },
): JobTransition {
  if (!canRetryDownload(job)) {
    return reject('JOB_RETRY_DOWNLOAD_NOT_ALLOWED', '仅支持对「下载失败」或「已取消」的任务重试下载。');
  }
  const missingKey = translationKeyCheck(job.subtitleTrack, options.translationConfigured);
  if (missingKey) {
    return missingKey;
  }
  return {
    ok: true,
    job: {
      ...job,
      status: 'queued_download',
      errorMessage: null,
      completedAt: null,
      downloadProgress: emptyDownloadProgress(),
      translationProgress: null,
      output: emptyJobOutput(options.layout),
    },
  };
}

export interface RetryTranslationFacts {
  translationConfigured: boolean;
}

export function retryTranslationTransition(job: Job, facts: RetryTranslationFacts): JobTransition {
  if (isActiveJob(job)) {
    return reject('JOB_IS_ACTIVE', '任务正在进行中，无法重试翻译。');
  }
  if (!job.subtitleTrack || job.subtitleTrack.isChinese) {
    return reject('TRANSLATION_NOT_APPLICABLE', '该任务未选择非中文字幕，无需执行翻译。');
  }
  if (!facts.translationConfigured) {
    return missingDeepSeekKey('无法重试翻译');
  }
  return {
    ok: true,
    job: {
      ...job,
      status: 'queued_translation',
      errorMessage: null,
      completedAt: null,
      translationProgress: null,
    },
  };
}

export interface DownloadedFiles {
  videoFolder: string;
  baseFileName: string;
  videoFilePath: string;
}

export type DownloadOutcome =
  | ({ kind: 'no_subtitle' } & DownloadedFiles)
  | ({ kind: 'chinese'; chineseSubtitlePath: string } & DownloadedFiles)
  | ({ kind: 'source_subtitle'; sourceSubtitlePath: string } & DownloadedFiles)
  | { kind: 'failed'; errorMessage: string; produced?: DownloadedFiles };

export function downloadOutcomeTransition(
  job: Job,
  outcome: DownloadOutcome,
  now: string,
): JobTransition {
  if (job.status !== 'downloading') {
    return reject('JOB_NOT_DOWNLOADING', '任务已不在下载中，下载结果不再写入。');
  }
  if (outcome.kind === 'failed') {
    return {
      ok: true,
      job: {
        ...job,
        status: 'download_failed',
        output: outcome.produced ? { ...job.output, ...outcome.produced } : job.output,
        errorMessage: outcome.errorMessage,
      },
    };
  }
  const { videoFolder, baseFileName, videoFilePath } = outcome;
  const queuesTranslation = outcome.kind === 'source_subtitle';
  return {
    ok: true,
    job: {
      ...job,
      status: queuesTranslation ? 'queued_translation' : 'completed',
      downloadProgress: { ...job.downloadProgress, percent: 100 },
      output: {
        videoFolder,
        baseFileName,
        videoFilePath,
        chineseSubtitlePath: outcome.kind === 'chinese' ? outcome.chineseSubtitlePath : null,
        sourceSubtitlePath: queuesTranslation ? outcome.sourceSubtitlePath : null,
        bilingualSubtitlePath: null,
      },
      errorMessage: null,
      ...(queuesTranslation ? {} : { completedAt: now }),
    },
  };
}

export function canOpenJobFolder(job: Job): boolean {
  return job.output.videoFolder !== '';
}

export function openFolderTransition(job: Job): JobTransition {
  if (!canOpenJobFolder(job)) {
    return reject('VIDEO_FOLDER_NOT_FOUND', '该任务尚未生成本地文件夹。');
  }
  return { ok: true, job };
}

export type TranslationOutcome =
  | { kind: 'completed'; bilingualSubtitlePath: string; totalCues: number }
  | { kind: 'failed'; errorMessage: string };

export function translationOutcomeTransition(
  job: Job,
  outcome: TranslationOutcome,
  now: string,
): Job | null {
  if (outcome.kind === 'failed') {
    if (job.status !== 'queued_translation' && job.status !== 'translating') {
      return null;
    }
    return { ...job, status: 'translation_failed', errorMessage: outcome.errorMessage };
  }
  if (job.status !== 'translating') {
    return null;
  }
  return {
    ...job,
    status: 'completed',
    translationProgress: { completedCues: outcome.totalCues, totalCues: outcome.totalCues },
    output: {
      ...job.output,
      chineseSubtitlePath: null,
      bilingualSubtitlePath: outcome.bilingualSubtitlePath,
    },
    errorMessage: null,
    completedAt: now,
  };
}
