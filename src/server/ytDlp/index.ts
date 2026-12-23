import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type {
  CookieSource,
  CookiesTestResponse,
  SourceVideo,
  SubtitleTrack,
  YtDlpFailure,
} from '../../shared/types.js';
import { resolveFfmpegLocation, resolveManagedBinary } from '../environmentCheck/index.js';
import { terminateTree, type HostPlatform } from '../hostPlatform.js';
import { normalizeYouTubeUrl } from '../sourceVideo.js';
import { cookieSourceProfile } from './cookieSource.js';
import { createInspectionSnapshots } from './inspectionSnapshots.js';
import {
  classifyFailure,
  syncedCookiesMissingFailure,
  unreadableMetadataFailure,
  type YtDlpScenario,
} from './failures.js';
import { parseSourceVideo } from './metadata.js';

export class YtDlpError extends Error {
  readonly failure: YtDlpFailure;

  constructor(failure: YtDlpFailure) {
    super(failure.hint ? `${failure.message}${failure.hint}` : failure.message);
    this.name = 'YtDlpError';
    this.failure = failure;
  }
}

export interface CookieTestTarget {
  cookieSource: CookieSource;
  syncedCookiesFile: string | null;
  ytDlpPath: string;
}

export interface YtDlpSettings extends CookieTestTarget {
  ffmpegPath: string;
}

export interface YtDlpDeps {
  dataDir: string;
  hostPlatform: HostPlatform;
  readSettings: () => Promise<YtDlpSettings>;
}

export interface YtDlpDownloadRequest {
  url: string;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
  outputDir: string;
  baseFileName: string;
  inspectionSnapshotVideoId: string | null;
}

export interface YtDlpProgress {
  percent: number;
  totalSizeText?: string;
  speedText?: string;
  etaText?: string;
}

export interface YtDlpDownloadOptions {
  signal: AbortSignal;
  onProgress: (progress: YtDlpProgress) => void;
}

export interface YtDlp {
  inspect(rawUrl: string, options?: { signal?: AbortSignal }): Promise<SourceVideo>;
  testCookies(target?: CookieTestTarget): Promise<CookiesTestResponse>;
  download(request: YtDlpDownloadRequest, options: YtDlpDownloadOptions): Promise<void>;
  pruneExpiredInspectionSnapshots(): Promise<void>;
}

type DownloadSource = { kind: 'url'; url: string } | { kind: 'snapshot'; snapshotPath: string };

interface StreamedRun {
  exitCode: number;
  output: string;
}

const YOUTUBE_COOKIE_TEST_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const MAX_CAPTURED_LOG_CHARS = 256 * 1024;
const YT_DLP_PROGRESS_RE =
  /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(~?\s*\S+)(?:\s+in\s+\S+)?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i;

const MP4_INCOMPATIBLE_PATTERNS: readonly RegExp[] = [
  /could not write header/i,
  /codec not currently supported in container/i,
  /not supported in mp4/i,
  /tag .* incompatible with output codec/i,
  /muxer does not support/i,
];

function jsRuntimeArgs(nodeExecutable: string): string[] {
  return ['--js-runtimes', `node:${nodeExecutable}`];
}

function inspectArgv(options: { url: string; nodeExecutable: string; cookieArgs: readonly string[] }): string[] {
  return [
    ...jsRuntimeArgs(options.nodeExecutable),
    '--no-playlist',
    '--dump-single-json',
    '--no-warnings',
    ...options.cookieArgs,
    '--',
    options.url,
  ];
}

function cookieTestArgv(options: { nodeExecutable: string; cookieArgs: readonly string[] }): string[] {
  return [
    ...jsRuntimeArgs(options.nodeExecutable),
    '--no-playlist',
    '--skip-download',
    '--no-warnings',
    '--print',
    'id',
    ...options.cookieArgs,
    '--',
    YOUTUBE_COOKIE_TEST_URL,
  ];
}

function downloadArgv(options: {
  source: DownloadSource;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
  outputTemplate: string;
  mergeOutputFormat: string;
  nodeExecutable: string;
  ffmpegLocation: string | undefined;
  cookieArgs: readonly string[];
}): string[] {
  const { qualityHeight: height, subtitleTrack } = options;
  return [
    ...jsRuntimeArgs(options.nodeExecutable),
    ...(options.ffmpegLocation ? ['--ffmpeg-location', options.ffmpegLocation] : []),
    ...options.cookieArgs,
    '--no-playlist',
    '--newline',
    '--force-overwrites',
    '-f',
    `bv*[height<=${height}]+ba/b[height<=${height}]/bv*+ba/b`,
    '--merge-output-format',
    options.mergeOutputFormat,
    '-o',
    options.outputTemplate,
    ...(subtitleTrack
      ? [
          subtitleTrack.origin === 'manual' ? '--write-subs' : '--write-auto-subs',
          '--sub-langs',
          subtitleTrack.languageCode,
          '--sub-format',
          'srt/vtt/best',
        ]
      : []),
    ...(options.source.kind === 'snapshot'
      ? ['--load-info-json', options.source.snapshotPath]
      : ['--', options.source.url]),
  ];
}

function parseProgressLine(rawLine: string): YtDlpProgress | null {
  const trimmed = rawLine.trim();
  const match = trimmed.match(YT_DLP_PROGRESS_RE);
  if (!match?.[1]) {
    return null;
  }

  const percent = Number.parseFloat(match[1]);
  if (!Number.isFinite(percent)) {
    return null;
  }

  const sizeText = match[2]?.replace(/\s+/g, '');
  const totalSizeText = sizeText && sizeText !== 'N/A' ? sizeText : undefined;
  const speedText = match[3] && match[3] !== 'Unknown' && match[3] !== 'N/A' ? match[3] : undefined;
  const etaText = match[4] && match[4] !== 'Unknown' && match[4] !== 'N/A' ? match[4] : undefined;

  return {
    percent: Math.min(100, Math.max(0, percent)),
    ...(totalSizeText ? { totalSizeText } : {}),
    ...(speedText ? { speedText } : {}),
    ...(etaText ? { etaText } : {}),
  };
}

function appendBounded(current: string, addition: string): string {
  const combined = current + addition;
  return combined.length <= MAX_CAPTURED_LOG_CHARS
    ? combined
    : combined.slice(combined.length - MAX_CAPTURED_LOG_CHARS);
}

function runStreamed(
  host: HostPlatform,
  command: string,
  argv: readonly string[],
  options: { cwd: string; signal: AbortSignal; onLine: (line: string) => void },
): Promise<StreamedRun> {
  const { signal, onLine } = options;
  return new Promise<StreamedRun>((resolve, reject) => {
    const child = host.commands.spawn(command, argv, { cwd: options.cwd, windowsHide: true });
    let output = '';
    const streams = {
      stdout: { decoder: new StringDecoder('utf8'), remainder: '' },
      stderr: { decoder: new StringDecoder('utf8'), remainder: '' },
    };

    const emit = (line: string) => {
      if (line.trim()) onLine(line);
    };
    const handleText = (stream: keyof typeof streams, text: string) => {
      output = appendBounded(output, text);
      const state = streams[stream];
      const lines = (state.remainder + text).split(/\r\n|\n|\r/);
      state.remainder = lines.pop() ?? '';
      lines.forEach(emit);
    };

    const onAbort = () => terminateTree(host, child);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => handleText('stdout', streams.stdout.decoder.write(chunk)));
    child.stderr?.on('data', (chunk: Buffer) => handleText('stderr', streams.stderr.decoder.write(chunk)));

    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code: number | null) => {
      signal.removeEventListener('abort', onAbort);
      for (const state of Object.values(streams)) {
        const flushed = state.decoder.end();
        if (flushed) output = appendBounded(output, flushed);
        emit(state.remainder + flushed);
      }
      resolve({ exitCode: code ?? 1, output });
    });
  });
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
}

export function createYtDlp(deps: YtDlpDeps): YtDlp {
  const { dataDir, hostPlatform: host, readSettings } = deps;
  const snapshots = createInspectionSnapshots({ dataDir, clock: host.clock });

  async function cookieArgsOrFail(
    scenario: YtDlpScenario,
    cookieSource: CookieSource,
    syncedCookiesFile: string | null,
    binary: string,
    signal: AbortSignal | undefined,
  ): Promise<string[]> {
    if (cookieSource.mode !== 'extension') {
      return cookieSourceProfile(cookieSource).args('');
    }
    if (syncedCookiesFile !== null) {
      return cookieSourceProfile(cookieSource).args(syncedCookiesFile);
    }
    try {
      await host.commands.execFile(binary, ['--version'], { signal, timeout: 10_000, windowsHide: true });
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
      const { cookieSource, syncedCookiesFile, ytDlpPath } = await readSettings();
      const binary = await resolveManagedBinary(host, 'yt-dlp', ytDlpPath);
      const argv = inspectArgv({
        url: url.canonicalUrl,
        nodeExecutable: host.nodeExecutable,
        cookieArgs: await cookieArgsOrFail('inspect', cookieSource, syncedCookiesFile, binary, signal),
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
      const { cookieSource, syncedCookiesFile, ytDlpPath, ffmpegPath } = await readSettings();
      const binary = await resolveManagedBinary(host, 'yt-dlp', ytDlpPath);
      const baseArgs = {
        qualityHeight: request.qualityHeight,
        subtitleTrack: request.subtitleTrack,
        outputTemplate: path.join(request.outputDir, `${request.baseFileName}.%(ext)s`),
        nodeExecutable: host.nodeExecutable,
        ffmpegLocation: await resolveFfmpegLocation(host, ffmpegPath),
        cookieArgs: await cookieArgsOrFail('download', cookieSource, syncedCookiesFile, binary, signal),
      };
      const onLine = (line: string) => {
        const progress = parseProgressLine(line);
        if (progress) onProgress(progress);
      };
      const attempt = (source: DownloadSource, mergeOutputFormat: string) =>
        runStreamed(host, binary, downloadArgv({ ...baseArgs, source, mergeOutputFormat }), {
          cwd: request.outputDir,
          signal,
          onLine,
        });
      const downloadFrom = async (source: DownloadSource) => {
        let run = await attempt(source, 'mp4/mkv');
        if (run.exitCode !== 0 && !signal.aborted && MP4_INCOMPATIBLE_PATTERNS.some((re) => re.test(run.output))) {
          run = await attempt(source, 'mkv');
        }
        return run;
      };

      const snapshotPath =
        request.inspectionSnapshotVideoId === null
          ? null
          : await snapshots.find(request.inspectionSnapshotVideoId, cookieSource.mode);
      if (snapshotPath) {
        const fromSnapshot = await downloadFrom({ kind: 'snapshot', snapshotPath }).catch(() => null);
        throwIfAborted(signal);
        if (fromSnapshot?.exitCode === 0) {
          return;
        }
      }

      let run: StreamedRun;
      try {
        run = await downloadFrom({ kind: 'url', url: request.url });
      } catch (error) {
        throwIfAborted(signal);
        throw new YtDlpError(classifyFailure('download', cookieSource, { error }));
      }
      throwIfAborted(signal);
      if (run.exitCode !== 0) {
        throw new YtDlpError(classifyFailure('download', cookieSource, { exitOutput: run.output }));
      }
    },

    async testCookies(target) {
      const { cookieSource, syncedCookiesFile, ytDlpPath } = target ?? (await readSettings());
      const { mode } = cookieSource;
      const binary = await resolveManagedBinary(host, 'yt-dlp', ytDlpPath);

      let args: string[];
      try {
        args = cookieTestArgv({
          nodeExecutable: host.nodeExecutable,
          cookieArgs: await cookieArgsOrFail('cookieTest', cookieSource, syncedCookiesFile, binary, undefined),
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
