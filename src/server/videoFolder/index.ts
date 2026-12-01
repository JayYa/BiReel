import type { VideoFolderLocation } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { HostPlatform } from '../hostPlatform.js';
import { removeVideoFolder, type RemoveOptions } from './deletion.js';
import { receiveDownload, type DownloadRun, type ReceivedDownload } from './download.js';
import { locateVideoFolder, pathsOf, type VideoIdentity } from './naming.js';
import { cleanupPartials } from './partials.js';
import {
  folderExists,
  hasSourceSubtitle,
  readSourceSubtitle,
  writeBilingual,
} from './subtitles.js';

export { isSameVideoFolderPath, type RemoveOptions } from './deletion.js';
export {
  invalidVideoFolderPathError,
  VideoFolderError,
  type VideoFolderErrorKind,
} from './errors.js';
export { MISSING_SOURCE_SUBTITLE } from './subtitles.js';
export type { DownloadRun, DownloadTarget, ReceivedDownload } from './download.js';
export type { VideoIdentity } from './naming.js';

export interface VideoFoldersOptions {
  clock: Clock;
  host: HostPlatform;
  dataDir: string;
}

export interface VideoFolder {
  receiveDownload(track: SubtitleTrack | null, download: DownloadRun): Promise<ReceivedDownload>;
  cleanupPartials(): Promise<number>;
  writeBilingual(ass: string): Promise<string>;
  readSourceSubtitle(): Promise<string>;
  hasSourceSubtitle(): Promise<boolean>;
  exists(): Promise<boolean>;
  remove(options: RemoveOptions): Promise<boolean>;
}

export interface VideoFolderAddress extends VideoFolderLocation {
  sourceSubtitlePath: string | null;
}

export interface VideoFolders {
  locate(downloadDir: string, video: VideoIdentity): VideoFolderLocation;
  at(location: VideoFolderAddress): VideoFolder;
}

export function createVideoFolders(options: VideoFoldersOptions): VideoFolders {
  const { clock } = options;
  const deletion = { clock, host: options.host, dataDir: options.dataDir };
  return {
    locate: locateVideoFolder,
    at(location) {
      const paths = pathsOf(location);
      return {
        receiveDownload: (track, download) => receiveDownload(paths, track, download, clock),
        cleanupPartials: () => cleanupPartials(paths, clock),
        writeBilingual: (ass) => writeBilingual(paths, ass, clock),
        readSourceSubtitle: () => readSourceSubtitle(location.sourceSubtitlePath),
        hasSourceSubtitle: () => hasSourceSubtitle(location.sourceSubtitlePath),
        exists: () => folderExists(paths),
        remove: (removeOptions) => removeVideoFolder(paths, removeOptions, deletion),
      };
    },
  };
}
