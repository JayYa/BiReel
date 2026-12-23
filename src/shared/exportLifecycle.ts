import type { Job } from './types.js';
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

export function enqueueExportTransition(job: Job, revision: unknown): JobTransition {
  if (job.revision !== revision) return reject('JOB_CHANGED', '任务已变化，请刷新后重试。');
  if (
    (job.status !== 'completed' && job.status !== 'export_failed') ||
    !job.output.videoFilePath ||
    (job.subtitleTrack &&
      !(job.subtitleTrack.isChinese ? job.output.chineseSubtitlePath : job.output.bilingualSubtitlePath))
  )
    return reject('EXPORT_NOT_APPLICABLE', '请先完成视频与所选字幕下载。');
  return ok({ ...job, status: 'queued_export', errorMessage: null, exportProgress: null });
}
