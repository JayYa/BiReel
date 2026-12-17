import { normalizeYouTubeUrl as parseUrl, type NormalizedYouTubeUrl } from '../shared/youtubeUrl.js';
import { CodedError } from './codedError.js';

export type { NormalizedYouTubeUrl } from '../shared/youtubeUrl.js';

export class SourceVideoUrlError extends CodedError<'INVALID_VIDEO_URL'> {
  constructor(message: string) {
    super('INVALID_VIDEO_URL', message);
  }
}

const CHINESE_LANGUAGE_RE = /^(?:zh|cmn|yue)(?:[-_].*)?$/i;
export function normalizeYouTubeUrl(input: string): NormalizedYouTubeUrl {
  try {
    return parseUrl(input);
  } catch (error) {
    throw new SourceVideoUrlError(error instanceof Error ? error.message : '视频链接无效');
  }
}
export function isChineseSubtitleLanguage(languageCode: string): boolean {
  return CHINESE_LANGUAGE_RE.test(languageCode.trim());
}
