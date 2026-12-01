import type { VideoFolderLocation } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { HostPlatform } from '../hostPlatform.js';
import { removeVideoFolder, type RemoveOptions } from './deletion.js';
import { receiveDownload, type DownloadRun, type ReceivedDownload } from './download.js';
import { locateVideoFolder, pathsOf, type VideoIdentity } from './naming.js';
import { cleanupPartials } from './partials.js';

export { isSameVideoFolderPath, type RemoveOptions } from './deletion.js';
export { VideoFolderError, type VideoFolderErrorKind } from './errors.js';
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
  remove(options: RemoveOptions): Promise<boolean>;
}

export interface VideoFolders {
  locate(downloadDir: string, video: VideoIdentity): VideoFolderLocation;
  at(location: VideoFolderLocation): VideoFolder;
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
        remove: (removeOptions) => removeVideoFolder(paths, removeOptions, deletion),
      };
    },
  };
}
