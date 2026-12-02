import type { JobStatus, SubtitleTrack } from '../../../shared/types.js';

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
