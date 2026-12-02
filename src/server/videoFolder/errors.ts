export type VideoFolderErrorKind = 'unsafe_path' | 'delete_failed';

export class VideoFolderError extends Error {
  readonly kind: VideoFolderErrorKind;

  constructor(kind: VideoFolderErrorKind, message: string) {
    super(message);
    this.name = 'VideoFolderError';
    this.kind = kind;
  }
}

export class SourceSubtitleMissingError extends Error {
  constructor(sourceSubtitlePath: string | null) {
    super(`Source Subtitle not found: ${sourceSubtitlePath ?? '(none recorded)'}`);
    this.name = 'SourceSubtitleMissingError';
  }
}

export function invalidVideoFolderPathError(): VideoFolderError {
  return new VideoFolderError('unsafe_path', '任务记录中的本地文件夹路径无效，已阻止删除磁盘目录以防误删。');
}
