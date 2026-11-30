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
    return reject(
      'MISSING_DEEPSEEK_API_KEY',
      '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。',
    );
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
