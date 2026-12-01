export type VideoFolderErrorKind = 'unsafe_path' | 'delete_failed';

export class VideoFolderError extends Error {
  readonly kind: VideoFolderErrorKind;

  constructor(kind: VideoFolderErrorKind, message: string) {
    super(message);
    this.name = 'VideoFolderError';
    this.kind = kind;
  }
}
