import path from 'node:path';
import type {
  CookieSource,
  CookiesTestResponse,
  SourceVideo,
  SubtitleTrack,
  YtDlpFailure,
} from '../../shared/types.js';
import { resolveFfmpegLocation, resolveManagedBinary } from '../managedBinaries.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SettingsStore } from '../settings/index.js';
import { normalizeYouTubeUrl } from '../sourceVideo.js';
import { cookieTestArgv, downloadArgv, inspectArgv, versionArgv, type DownloadSource } from './argv.js';
import { cookieSourceProfile } from './cookieSource.js';
import { createInspectionSnapshots } from './inspectionSnapshots.js';
import {
  classifyFailure,
  syncedCookiesMissingFailure,
  unreadableMetadataFailure,
  type YtDlpScenario,
} from './failures.js';
import { parseSourceVideo } from './metadata.js';
import { runStreamed, type StreamedRun } from './process.js';
import { parseProgressLine, type YtDlpProgress } from './progress.js';

export class YtDlpError extends Error {
  readonly failure: YtDlpFailure;

  constructor(failure: YtDlpFailure) {
    super(failure.hint ? `${failure.message}${failure.hint}` : failure.message);
    this.name = 'YtDlpError';
    this.failure = failure;
  }
}

export interface YtDlpDeps {
  hostPlatform: HostPlatform;
  settingsStore: SettingsStore;
}

export interface YtDlpDownloadRequest {
  url: string;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
  outputDir: string;
  baseFileName: string;
  inspectionSnapshotVideoId: string | null;
}

export type YtDlpContainer = 'mp4' | 'mkv';

export type { YtDlpProgress } from './progress.js';

export interface YtDlpDownloadOptions {
  signal: AbortSignal;
  onProgress: (progress: YtDlpProgress) => void;
}

export interface CookieTestOverrides {
  cookieSource?: CookieSource;
  ytDlpPath?: string;
}

export interface YtDlp {
  inspect(rawUrl: string, options?: { signal?: AbortSignal }): Promise<SourceVideo>;
  testCookies(overrides?: CookieTestOverrides): Promise<CookiesTestResponse>;
  download(request: YtDlpDownloadRequest, options: YtDlpDownloadOptions): Promise<{ container: YtDlpContainer }>;
  pruneExpiredInspectionSnapshots(): Promise<void>;
}

const MERGED_CONTAINER_RE = /^\[Merger\] Merging formats into ".*\.(mp4|mkv)"$/i;

const MP4_INCOMPATIBLE_PATTERNS: readonly RegExp[] = [
  /could not write header/i,
  /codec not currently supported in container/i,
  /not supported in mp4/i,
  /tag .* incompatible with output codec/i,
  /muxer does not support/i,
];

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
}

export function createYtDlp(deps: YtDlpDeps): YtDlp {
  const { hostPlatform: host, settingsStore } = deps;
  const snapshots = createInspectionSnapshots({ dataDir: settingsStore.dataDir, clock: host.clock });

  async function cookieArgsOrFail(
    scenario: YtDlpScenario,
    cookieSource: CookieSource,
    binary: string,
    signal: AbortSignal | undefined,
  ): Promise<string[]> {
    if (cookieSource.mode !== 'extension' || (await settingsStore.syncedCookies.isSynced())) {
      return cookieSourceProfile(cookieSource).args(settingsStore.syncedCookies.filePath);
    }
    try {
      await host.commands.execFile(binary, versionArgv(), { signal, timeout: 10_000, windowsHide: true });
    } catch (error) {
      throwIfAborted(signal);
      const failure = classifyFailure(scenario, cookieSource, { error });
      if (failure.kind === 'yt_dlp_missing') throw new YtDlpError(failure);
    }
    throw new YtDlpError(syncedCookiesMissingFailure());
  }

  return {
    async pruneExpiredInspectionSnapshots() {
      await snapshots.pruneExpired().catch(() => {});
    },

    async inspect(rawUrl, options = {}) {
      const { signal } = options;
      throwIfAborted(signal);
      const url = normalizeYouTubeUrl(rawUrl);
      const config = await settingsStore.getConfig();
      const { cookieSource } = config;
      const binary = await resolveManagedBinary(host, 'yt-dlp', config.binaries.ytDlpPath);
      const argv = inspectArgv({
        url: url.canonicalUrl,
        nodeExecutable: host.nodeExecutable,
        cookieArgs: await cookieArgsOrFail('inspect', cookieSource, binary, signal),
      });
      let stdout: string;
      try {
        ({ stdout } = await host.commands.execFile(binary, argv, {
          signal,
          timeout: 60_000,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        }));
      } catch (error) {
        throwIfAborted(signal);
        throw new YtDlpError(classifyFailure('inspect', cookieSource, { error }));
      }
      const parsed = parseSourceVideo(stdout, url);
      if (!parsed) throw new YtDlpError(unreadableMetadataFailure());
      if (parsed.reportedVideoId) {
        await snapshots.save(parsed.reportedVideoId, stdout, cookieSource.mode).catch(() => {});
      }
      return parsed.sourceVideo;
    },

    async download(request, { signal, onProgress }) {
      throwIfAborted(signal);
      const config = await settingsStore.getConfig();
      const { cookieSource } = config;
      const binary = await resolveManagedBinary(host, 'yt-dlp', config.binaries.ytDlpPath);
      const baseArgs = {
        qualityHeight: request.qualityHeight,
        subtitleTrack: request.subtitleTrack,
        outputTemplate: path.join(request.outputDir, `${request.baseFileName}.%(ext)s`),
        nodeExecutable: host.nodeExecutable,
        ffmpegLocation: await resolveFfmpegLocation(host, config.binaries.ffmpegPath),
        cookieArgs: await cookieArgsOrFail('download', cookieSource, binary, signal),
      };
      let merged: YtDlpContainer | undefined;
      const onLine = (line: string) => {
        const progress = parseProgressLine(line);
        if (progress) {
          onProgress(progress);
          return;
        }
        const container = MERGED_CONTAINER_RE.exec(line.trim())?.[1]?.toLowerCase();
        if (container === 'mp4' || container === 'mkv') merged = container;
      };
      const attempt = (source: DownloadSource, mergeOutputFormat: string) => {
        merged = undefined;
        return runStreamed(host, binary, downloadArgv({ ...baseArgs, source, mergeOutputFormat }), {
          cwd: request.outputDir,
          signal,
          onLine,
        });
      };
      const downloadFrom = async (source: DownloadSource) => {
        let requested: YtDlpContainer = 'mp4';
        let run = await attempt(source, 'mp4/mkv');
        if (run.exitCode !== 0 && !signal.aborted && MP4_INCOMPATIBLE_PATTERNS.some((re) => re.test(run.output))) {
          requested = 'mkv';
          run = await attempt(source, 'mkv');
        }
        return { run, requested };
      };

      const snapshotPath =
        request.inspectionSnapshotVideoId === null
          ? null
          : await snapshots.find(request.inspectionSnapshotVideoId, cookieSource.mode);
      if (snapshotPath) {
        const fromSnapshot = await downloadFrom({ kind: 'snapshot', snapshotPath }).catch(() => null);
        throwIfAborted(signal);
        if (fromSnapshot?.run.exitCode === 0) {
          return { container: merged ?? fromSnapshot.requested };
        }
      }

      let requested: YtDlpContainer;
      let run: StreamedRun;
      try {
        ({ run, requested } = await downloadFrom({ kind: 'url', url: request.url }));
      } catch (error) {
        throwIfAborted(signal);
        throw new YtDlpError(classifyFailure('download', cookieSource, { error }));
      }
      throwIfAborted(signal);
      if (run.exitCode !== 0) {
        throw new YtDlpError(classifyFailure('download', cookieSource, { exitOutput: run.output }));
      }
      return { container: merged ?? requested };
    },

    async testCookies(overrides = {}) {
      const config = await settingsStore.getConfig();
      const cookieSource = overrides.cookieSource ?? config.cookieSource;
      const ytDlpPath = overrides.ytDlpPath?.trim() || config.binaries.ytDlpPath;
      const { mode } = cookieSource;
      const binary = await resolveManagedBinary(host, 'yt-dlp', ytDlpPath);

      let args: string[];
      try {
        args = cookieTestArgv({
          nodeExecutable: host.nodeExecutable,
          cookieArgs: await cookieArgsOrFail('cookieTest', cookieSource, binary, undefined),
        });
      } catch (err) {
        if (err instanceof YtDlpError) return { ok: false, mode, failure: err.failure, latencyMs: 0 };
        throw err;
      }

      const startedAt = host.clock.now();
      try {
        await host.commands.execFile(binary, args, { timeout: 30_000, windowsHide: true });
        return {
          ok: true,
          mode,
          message: cookieSourceProfile(cookieSource).cookieTestSuccessMessage,
          latencyMs: host.clock.now() - startedAt,
        };
      } catch (error) {
        return {
          ok: false,
          mode,
          failure: classifyFailure('cookieTest', cookieSource, { error }),
          latencyMs: host.clock.now() - startedAt,
        };
      }
    },
  };
}
