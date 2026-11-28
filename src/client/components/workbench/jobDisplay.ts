import type { Job, JobStatus, SubtitleTrack } from '../../../shared/types.js';

export const JOB_STATUS_META: Record<JobStatus, { label: string; pillClass: string }> = {
  queued_download: { label: '排队下载中', pillClass: 'pill-neutral' },
  downloading: { label: '下载中', pillClass: 'pill-accent' },
  queued_translation: { label: '等待翻译', pillClass: 'pill-accent' },
  translating: { label: '翻译中', pillClass: 'pill-accent' },
  completed: { label: '已完成', pillClass: 'pill-success' },
  download_failed: { label: '下载失败', pillClass: 'pill-danger' },
  translation_failed: { label: '翻译失败', pillClass: 'pill-danger' },
  cancelled: { label: '已取消', pillClass: 'pill-warning' },
};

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

export function isActiveJob(job: Job): boolean {
  return (
    job.status === 'queued_download' ||
    job.status === 'downloading' ||
    job.status === 'queued_translation' ||
    job.status === 'translating'
  );
}

export function canRetryDownload(job: Job): boolean {
  return job.status === 'download_failed' || job.status === 'cancelled';
}

export function canRetryTranslation(job: Job): boolean {
  if (isActiveJob(job)) {
    return false;
  }
  if (job.status === 'translation_failed') {
    return true;
  }
  return Boolean(
    job.subtitleTrack && !job.subtitleTrack.isChinese && job.output.sourceSubtitlePath,
  );
}

export function canOpenJobFolder(job: Job): boolean {
  if (!job.output.videoFolder) {
    return false;
  }
  return (
    job.status === 'completed' ||
    job.status === 'queued_translation' ||
    job.status === 'translating' ||
    job.status === 'translation_failed' ||
    job.output.videoFilePath !== null
  );
}
