import type { VideoFolderLocation } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { HostPlatform } from '../hostPlatform.js';
import { receiveDownload, type DownloadRun, type ReceivedDownload } from './download.js';
import { locateVideoFolder, pathsOf, type VideoIdentity } from './naming.js';
import { cleanupPartials } from './partials.js';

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
}

export interface VideoFolders {
  locate(downloadDir: string, video: VideoIdentity): VideoFolderLocation;
  at(location: VideoFolderLocation): VideoFolder;
}

export function createVideoFolders(options: VideoFoldersOptions): VideoFolders {
  const { clock } = options;
  return {
    locate: locateVideoFolder,
    at(location) {
      const paths = pathsOf(location);
      return {
        receiveDownload: (track, download) => receiveDownload(paths, track, download, clock),
        cleanupPartials: () => cleanupPartials(paths, clock),
      };
    },
  };
}
