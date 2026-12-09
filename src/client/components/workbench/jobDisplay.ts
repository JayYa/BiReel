import type { Job, JobStatus, SubtitleTrack } from '../../../shared/types.js';

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued_download: '排队下载中',
  downloading: '下载中',
  queued_translation: '等待翻译',
  translating: '翻译中',
  completed: '已完成',
  download_failed: '下载失败',
  translation_failed: '翻译失败',
  cancelled: '已取消',
};

const COUNT_FORMAT = new Intl.NumberFormat('zh-CN');

export function formatCount(value: number): string {
  return COUNT_FORMAT.format(value);
}

export function formatJobSubtitleSummary(track: SubtitleTrack | null): string {
  if (!track) {
    return '不下载字幕';
  }
  const originTag = track.origin === 'manual' ? '人工' : '自动';
  if (track.isChinese) {
    return `中文字幕（${originTag} · ${track.languageCode}）`;
  }
  return `双语翻译（${originTag} · ${track.languageCode}）`;
}

export type JobTone = 'failed' | 'active' | 'waiting' | 'done' | 'cancelled';

export const JOB_TONE: Record<JobStatus, JobTone> = {
  download_failed: 'failed',
  translation_failed: 'failed',
  downloading: 'active',
  translating: 'active',
  queued_download: 'waiting',
  queued_translation: 'waiting',
  cancelled: 'cancelled',
  completed: 'done',
};

const TONE_ORDER: Record<JobTone, number> = { failed: 0, active: 1, waiting: 2, cancelled: 3, done: 4 };

export function sortJobsForAttention(jobs: readonly Job[]): Job[] {
  return jobs
    .map((job, index) => ({ job, index }))
    .sort((a, b) => TONE_ORDER[JOB_TONE[a.job.status]] - TONE_ORDER[JOB_TONE[b.job.status]] || a.index - b.index)
    .map(({ job }) => job);
}

export type StageState = 'waiting' | 'active' | 'done' | 'failed' | 'skipped' | 'cancelled';

export interface StageView {
  state: StageState;
  label: string;
}

function downloadFinished(job: Job): boolean {
  return job.translationProgress !== null || job.output.videoFilePath !== null;
}

export function downloadStage(job: Job): StageView {
  switch (job.status) {
    case 'queued_download':
      return { state: 'waiting', label: '排队中' };
    case 'downloading':
      return { state: 'active', label: '' };
    case 'download_failed':
      return { state: 'failed', label: '失败' };
    case 'cancelled':
      return downloadFinished(job) ? { state: 'done', label: '完成' } : { state: 'cancelled', label: '已停止' };
    default:
      return { state: 'done', label: '完成' };
  }
}

export function translationStage(job: Job): StageView {
  const track = job.subtitleTrack;
  if (!track) {
    return { state: 'skipped', label: '不下载字幕' };
  }
  if (track.isChinese) {
    return { state: 'skipped', label: '中文字幕，无需翻译' };
  }
  switch (job.status) {
    case 'queued_download':
    case 'downloading':
    case 'download_failed':
      return { state: 'waiting', label: '等下载完成' };
    case 'queued_translation':
      return { state: 'waiting', label: '排队中' };
    case 'translating':
      return { state: 'active', label: '' };
    case 'translation_failed':
      return { state: 'failed', label: '失败' };
    case 'cancelled':
      return { state: 'cancelled', label: '已停止' };
    default:
      return { state: 'done', label: '完成' };
  }
}
