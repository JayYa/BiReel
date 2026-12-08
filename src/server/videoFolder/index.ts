import type { DownloadDirCheck, VideoFolderLocation } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { HostPlatform } from '../hostPlatform.js';
import { removeVideoFolder, type RemoveOptions } from './deletion.js';
import { prepareDownloadRoot } from './downloadRoot.js';
import { receiveDownload, type DownloadRun, type ReceivedDownload } from './download.js';
import { locateVideoFolder, pathsOf, type VideoIdentity } from './naming.js';
import { cleanupPartials } from './partials.js';
import { folderExists, hasSourceSubtitle, readSourceSubtitle, writeBilingual } from './subtitles.js';

export { isSameVideoFolderPath, type RemoveOptions } from './deletion.js';
export { SourceSubtitleMissingError, VideoFolderError, type VideoFolderErrorKind } from './errors.js';
export type { DownloadRun, ReceivedDownload } from './download.js';
export type { VideoIdentity } from './naming.js';

export interface VideoFoldersOptions {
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
  prepareDownloadRoot(rawRoot: string): Promise<DownloadDirCheck>;
  locate(downloadDir: string, video: VideoIdentity): VideoFolderLocation;
  at(location: VideoFolderAddress): VideoFolder;
}

export function createVideoFolders(options: VideoFoldersOptions): VideoFolders {
  const deletion = { host: options.host, dataDir: options.dataDir };
  return {
    prepareDownloadRoot,
    locate: locateVideoFolder,
    at(location) {
      const paths = pathsOf(location);
      return {
        receiveDownload: (track, download) => receiveDownload(paths, track, download),
        cleanupPartials: () => cleanupPartials(paths),
        writeBilingual: (ass) => writeBilingual(paths, ass),
        readSourceSubtitle: () => readSourceSubtitle(location.sourceSubtitlePath),
        hasSourceSubtitle: () => hasSourceSubtitle(location.sourceSubtitlePath),
        exists: () => folderExists(paths),
        remove: (removeOptions) => removeVideoFolder(paths, removeOptions, deletion),
      };
    },
  };
}
