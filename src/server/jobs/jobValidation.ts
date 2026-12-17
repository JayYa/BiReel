import type { ApiErrorCode } from '../../shared/apiErrors.js';
import { isRecord } from '../../shared/guards.js';
import type { DownloadSelection, Job } from '../../shared/types.js';
import { CodedError } from '../codedError.js';

type JobValidationErrorCode = Extract<ApiErrorCode, 'JOB_VALIDATION_ERROR' | 'INVALID_SUBTITLE_TRACK'>;

export class JobValidationError extends CodedError<JobValidationErrorCode> {
  constructor(message: string, code: JobValidationErrorCode) {
    super(code, message);
  }
}

export function validateStartDownload(job: Job, input: unknown): DownloadSelection | null {
  const video = job.sourceVideo;
  if (job.status !== 'inspected' || !video) return null;
  if (
    !isRecord(input) ||
    typeof input.qualityHeight !== 'number' ||
    !video.qualities.some((q) => q.height === input.qualityHeight)
  ) {
    throw new JobValidationError('请选择解析结果中的视频清晰度。', 'JOB_VALIDATION_ERROR');
  }
  const subtitleTrack =
    input.subtitleTrackId === null ? null : video.subtitleTracks.find((t) => t.id === input.subtitleTrackId);
  if (subtitleTrack === undefined)
    throw new JobValidationError('请选择解析结果中的字幕轨道。', 'INVALID_SUBTITLE_TRACK');
  return { qualityHeight: input.qualityHeight, subtitleTrack };
}
