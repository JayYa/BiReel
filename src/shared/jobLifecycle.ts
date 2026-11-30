import type { Job, JobStatus } from './types.js';

export type JobLifecycleErrorCode =
  | 'JOB_NOT_CANCELLABLE'
  | 'JOB_IS_ACTIVE'
  | 'JOB_NOT_DOWNLOADING'
  | 'VIDEO_FOLDER_NOT_FOUND'
  | 'TRANSLATION_NOT_APPLICABLE'
  | 'MISSING_DEEPSEEK_API_KEY';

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
    return reject(
      'MISSING_DEEPSEEK_API_KEY',
      '尚未配置 DeepSeek API Key，无法重试翻译。请先前往「设置」页填写并保存 DeepSeek API Key。',
    );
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
