import type { ApiErrorCode } from '../../shared/apiErrors.js';
import { isRecord } from '../../shared/guards.js';
import { isSourceVideoDetails } from '../../shared/payloadGuards.js';
import type { CreateJobRequest, Job, SubtitleTrack } from '../../shared/types.js';
import { CodedError } from '../codedError.js';
import { isChineseSubtitleLanguage, normalizeYouTubeUrl, SourceVideoUrlError } from '../sourceVideo.js';

type JobValidationErrorCode = Extract<
  ApiErrorCode,
  'JOB_VALIDATION_ERROR' | 'INVALID_VIDEO_URL' | 'INVALID_SOURCE_VIDEO' | 'INVALID_SUBTITLE_TRACK'
>;

export class JobValidationError extends CodedError<JobValidationErrorCode> {
  constructor(message: string, code: JobValidationErrorCode) {
    super(code, message);
  }
}

export const INCOMPLETE_VIDEO_MESSAGE = '视频信息不完整，请重新解析链接。';

const SUBTITLE_LANGUAGE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

function requiredText(value: unknown, message: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new JobValidationError(message, 'JOB_VALIDATION_ERROR');
  }
  return value;
}

export function validateStartDownload(job: Job, input: unknown): CreateJobRequest | null {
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
  return { video, qualityHeight: input.qualityHeight, subtitleTrack };
}

export function validateCreateJobInput(input: unknown): CreateJobRequest {
  if (!isRecord(input) || !isRecord(input.video)) {
    throw new JobValidationError('缺少视频信息，请先解析 YouTube 链接后再开始下载。', 'JOB_VALIDATION_ERROR');
  }
  const video = input.video;
  requiredText(video.videoId, '视频 ID 缺失，请重新解析链接。');
  const canonicalUrl = requiredText(video.canonicalUrl, '视频链接缺失，请重新解析链接。');

  let normalizedUrl;
  try {
    normalizedUrl = normalizeYouTubeUrl(canonicalUrl);
  } catch (err) {
    const message =
      err instanceof SourceVideoUrlError ? err.message : '视频链接无效，请重新解析有效的 YouTube 单个视频链接。';
    throw new JobValidationError(message, 'INVALID_VIDEO_URL');
  }

  const title = requiredText(video.title, '视频标题缺失，请重新解析链接。');
  if (!isSourceVideoDetails(video)) {
    throw new JobValidationError(INCOMPLETE_VIDEO_MESSAGE, 'INVALID_SOURCE_VIDEO');
  }
  const qualityHeight = Number(input.qualityHeight);
  if (!Number.isFinite(qualityHeight) || qualityHeight <= 0) {
    throw new JobValidationError('请选择有效的视频清晰度。', 'JOB_VALIDATION_ERROR');
  }

  let subtitleTrack: SubtitleTrack | null = null;
  if (input.subtitleTrack !== null && input.subtitleTrack !== undefined) {
    const rawTrack = input.subtitleTrack;
    if (
      !isRecord(rawTrack) ||
      typeof rawTrack.languageCode !== 'string' ||
      !rawTrack.languageCode.trim() ||
      (rawTrack.origin !== 'manual' && rawTrack.origin !== 'auto')
    ) {
      throw new JobValidationError('字幕轨道参数无效，请重新选择字幕轨道。', 'JOB_VALIDATION_ERROR');
    }
    const languageCode = rawTrack.languageCode.trim();
    if (!SUBTITLE_LANGUAGE_CODE_RE.test(languageCode)) {
      throw new JobValidationError('字幕语言代码格式无效，请重新选择字幕轨道。', 'INVALID_SUBTITLE_TRACK');
    }
    subtitleTrack = {
      id: typeof rawTrack.id === 'string' && rawTrack.id ? rawTrack.id : `${rawTrack.origin}:${languageCode}`,
      languageCode,
      languageName:
        typeof rawTrack.languageName === 'string' && rawTrack.languageName.trim()
          ? rawTrack.languageName.trim()
          : languageCode,
      origin: rawTrack.origin,
      isChinese: isChineseSubtitleLanguage(languageCode),
    };
  }

  return {
    video: {
      ...video,
      title,
      videoId: normalizedUrl.videoId,
      canonicalUrl: normalizedUrl.canonicalUrl,
    },
    qualityHeight: Math.round(qualityHeight),
    subtitleTrack,
  };
}
