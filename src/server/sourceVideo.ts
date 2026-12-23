import { normalizeYouTubeUrl as parseUrl, type NormalizedYouTubeUrl } from '../shared/youtubeUrl.js';
import { CodedError } from './codedError.js';

export class SourceVideoUrlError extends CodedError<'INVALID_VIDEO_URL'> {
  constructor(message: string) {
    super('INVALID_VIDEO_URL', message);
  }
}

export function normalizeYouTubeUrl(input: string): NormalizedYouTubeUrl {
  try {
    return parseUrl(input);
  } catch (error) {
    throw new SourceVideoUrlError(error instanceof Error ? error.message : '视频链接无效');
  }
}
