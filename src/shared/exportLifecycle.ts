import type { Job, JobStatus } from './types.js';
import { ok, reject, rejectStage, type JobTransition, type StageTransition } from './jobTransition.js';
export function beginExportTransition(job: Job): StageTransition {
  return job.status === 'queued_export'
    ? ok({ ...job, status: 'exporting' })
    : rejectStage('JOB_NOT_QUEUED_FOR_EXPORT', '任务已不在导出队列中。');
}
export function exportProgressTransition(
  job: Job,
  exportProgress: NonNullable<Job['exportProgress']>,
): StageTransition {
  return job.status === 'exporting'
    ? ok({ ...job, exportProgress })
    : rejectStage('JOB_NOT_EXPORTING', '任务已不在导出中。');
}
export type ExportOutcome = { exportVideoPath: string } | { errorMessage: string };
export function exportOutcomeTransition(job: Job, outcome: ExportOutcome): StageTransition {
  if (job.status !== 'exporting') return rejectStage('JOB_NOT_EXPORTING', '任务已不在导出中。');
  if ('errorMessage' in outcome)
    return ok({ ...job, status: 'export_failed', exportProgress: null, errorMessage: outcome.errorMessage });
  return ok({ ...job, status: 'completed', exportProgress: null, output: { ...job.output, ...outcome } });
}

export interface ExportFacts {
  sourceOnDisk: boolean;
  subtitleOnDisk: boolean;
  ffmpegAvailable: boolean;
  assFilter: boolean;
}

export function exportSubtitle(job: Job) {
  return !job.subtitleTrack
    ? null
    : job.subtitleTrack.isChinese
      ? job.output.chineseSubtitlePath
      : job.output.bilingualSubtitlePath;
}

export function enqueueExportTransition(job: Job, revision: number, facts: ExportFacts): JobTransition {
  if (job.revision !== revision) return reject('JOB_CHANGED', '任务已变化，请刷新后重试。');
  if (
    (job.status !== 'completed' && job.status !== 'export_failed') ||
    !job.output.videoFilePath ||
    (job.subtitleTrack && !exportSubtitle(job))
  )
    return reject('EXPORT_NOT_APPLICABLE', '请先完成视频与所选字幕下载。');
  if (!facts.sourceOnDisk) return reject('EXPORT_NOT_APPLICABLE', '未找到源视频，请重新下载。');
  if (job.subtitleTrack && !facts.subtitleOnDisk)
    return reject(
      'EXPORT_NOT_APPLICABLE',
      job.subtitleTrack.isChinese ? '未找到中文字幕（.srt），请重新下载。' : '未找到双语字幕（.ass），请重新翻译。',
    );
  if (!facts.ffmpegAvailable) return reject('EXPORT_NOT_APPLICABLE', '请安装 ffmpeg 或在设置中检查可执行文件路径。');
  if (job.subtitleTrack && !facts.assFilter)
    return reject('EXPORT_NOT_APPLICABLE', '无法烧录字幕，请安装支持 ass 滤镜（libass）的 ffmpeg。');
  return ok({ ...job, status: 'queued_export', errorMessage: null, exportProgress: null });
}

export function isExportStatus(status: JobStatus) {
  return status === 'queued_export' || status === 'exporting' || status === 'export_failed';
}

export function invalidateExport(job: Job): Job {
  return { ...job, output: { ...job.output, exportVideoPath: null } };
}

export function previewExport(job: Job) {
  return enqueueExportTransition(job, job.revision, {
    sourceOnDisk: true,
    subtitleOnDisk: true,
    ffmpegAvailable: true,
    assFilter: true,
  }).ok;
}
