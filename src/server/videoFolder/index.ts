import {
  checkExportInputs,
  readChineseSubtitle,
  publishExport,
  removeExportedVideo,
  type ExportRequest,
  type EncodeVideo,
} from './export.js';
import type { DownloadDirCheck, VideoFolderLocation } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { HostPlatform } from '../hostPlatform.js';
import { removeVideoFolder, type RemoveOptions } from './deletion.js';
import { receiveDownload, type DownloadRun, type ReceivedDownload } from './download.js';
import {
  cleanupPartials,
  folderExists,
  hasNonemptyFile,
  prepareDownloadRoot,
  readSourceSubtitle,
  writeBilingual,
} from './files.js';
import { locateVideoFolder, pathsOf, type VideoIdentity } from './naming.js';

export { isSameVideoFolderPath, type RemoveOptions } from './deletion.js';
export { SourceSubtitleMissingError } from './files.js';
export type { DownloadRun, ReceivedDownload } from './download.js';
export type { VideoIdentity } from './naming.js';

export interface VideoFoldersOptions {
  host: HostPlatform;
  dataDir: string;
}

export interface VideoFolder {
  removeExportedVideo(videoId: string): Promise<void>;
  checkExportInputs(
    sourceVideoPath: string | null,
    subtitlePath: string | null,
  ): Promise<{ sourceOnDisk: boolean; subtitleOnDisk: boolean }>;
  readChineseSubtitle(videoId: string, file: string, signal: AbortSignal): Promise<string>;
  publishExport(request: ExportRequest, encode: EncodeVideo): Promise<string>;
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
        removeExportedVideo: (videoId) => removeExportedVideo(paths, videoId),
        checkExportInputs: (source, subtitle) => checkExportInputs(paths, source, subtitle),
        readChineseSubtitle: (videoId, file, signal) => readChineseSubtitle(paths, videoId, file, signal),
        publishExport: (request, encode) => publishExport(paths, request, encode),
        receiveDownload: (track, download) => receiveDownload(paths, track, download),
        cleanupPartials: () => cleanupPartials(paths),
        writeBilingual: (ass) => writeBilingual(paths, ass),
        readSourceSubtitle: () => readSourceSubtitle(location.sourceSubtitlePath),
        hasSourceSubtitle: () => hasNonemptyFile(location.sourceSubtitlePath),
        exists: () => folderExists(paths),
        remove: (removeOptions) => removeVideoFolder(paths, removeOptions, deletion),
      };
    },
  };
}
