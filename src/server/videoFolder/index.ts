import type { DownloadDirCheck, VideoFolderLocation } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { HostPlatform } from '../hostPlatform.js';
import { removeExportedVideo, publishExport, removeVideoFolder, type RemoveOptions } from './deletion.js';
import { receiveDownload, type DownloadRun, type ReceivedDownload } from './download.js';
import {
  cleanupPartials,
  folderExists,
  hasNonemptyFile,
  prepareDownloadRoot,
  readSourceSubtitle,
  readChineseSubtitle,
  withTemporaryAss,
  writeBilingual,
} from './files.js';
import { locateVideoFolder, pathsOf, type VideoIdentity } from './naming.js';

export { isSameVideoFolderPath, type RemoveOptions } from './deletion.js';
export { hasNonemptyFile, SourceSubtitleMissingError } from './files.js';
export type { DownloadRun, ReceivedDownload } from './download.js';
export type { VideoIdentity } from './naming.js';

export interface VideoFoldersOptions {
  host: HostPlatform;
  dataDir: string;
}

export interface VideoFolder {
  removeExportedVideo(videoId: string): Promise<void>;
  publishExport(
    videoId: string,
    source: string | null,
    signal: AbortSignal,
    encode: (temp: string) => Promise<void>,
  ): Promise<string>;
  receiveDownload(track: SubtitleTrack | null, download: DownloadRun): Promise<ReceivedDownload>;
  cleanupPartials(): Promise<number>;
  writeBilingual(ass: string): Promise<string>;
  readSourceSubtitle(): Promise<string>;
  readChineseSubtitle(file: string, signal: AbortSignal): Promise<string>;
  withTemporaryAss<T>(content: string, signal: AbortSignal, burn: (file: string) => Promise<T>): Promise<T>;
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
        removeExportedVideo: (videoId) => removeExportedVideo(paths, videoId),
        publishExport: (videoId, source, signal, encode) => publishExport(paths, videoId, source, signal, encode),
        receiveDownload: (track, download) => receiveDownload(paths, track, download),
        cleanupPartials: () => cleanupPartials(paths),
        writeBilingual: (ass) => writeBilingual(paths, ass),
        readSourceSubtitle: () => readSourceSubtitle(location.sourceSubtitlePath),
        readChineseSubtitle: (file, signal) => readChineseSubtitle(paths, file, signal),
        withTemporaryAss: (content, signal, burn) => withTemporaryAss(paths, content, signal, burn),
        hasSourceSubtitle: () => hasNonemptyFile(location.sourceSubtitlePath),
        exists: () => folderExists(paths),
        remove: (removeOptions) => removeVideoFolder(paths, removeOptions, deletion),
      };
    },
  };
}
