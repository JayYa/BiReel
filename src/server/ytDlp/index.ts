import path from 'node:path';
import type { CookieSource, CookiesTestResponse, SubtitleTrack, YtDlpFailure } from '../../shared/types.js';
import { getBrowserDisplayLabel } from '../cookies.js';
import { resolveManagedBinary } from '../hostAdapter.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SettingsStore } from '../settingsStore.js';
import { cookieArgs, cookieTestArgv, downloadArgv, inspectArgv } from './argv.js';
import { classifyFailure, processOutput, type YtDlpScenario } from './failures.js';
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
}

export type YtDlpContainer = 'mp4' | 'mkv';

export type { YtDlpProgress } from './progress.js';

export interface YtDlpDownloadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: YtDlpProgress) => void;
}

export interface CookieTestOverrides {
  cookieSource?: CookieSource;
  ytDlpPath?: string;
  signal?: AbortSignal;
}

export type CookieTestResult = CookiesTestResponse;

export interface YtDlp {
  inspect(url: string, options?: { signal?: AbortSignal }): Promise<string>;
  testCookies(overrides?: CookieTestOverrides): Promise<CookieTestResult>;
  download(request: YtDlpDownloadRequest, options?: YtDlpDownloadOptions): Promise<{ container: YtDlpContainer }>;
}

function cookieTestSuccessMessage(cookieSource: CookieSource): string {
  if (cookieSource.mode === 'browser') {
    return `已成功从 ${getBrowserDisplayLabel(cookieSource.browser)} 读取 Cookies 并通过 YouTube 访问验证。`;
  }
  if (cookieSource.mode === 'extension') {
    return '已使用配套扩展同步的 Cookies 通过 YouTube 访问验证。';
  }
  return '当前未使用 Cookies，已验证可直接访问 YouTube。';
}

const MERGED_CONTAINER_RE = /^\[Merger\] Merging formats into ".*\.(mp4|mkv)"$/i;

const MP4_INCOMPATIBLE_PATTERNS: readonly RegExp[] = [
  /could not write header/i,
  /codec not currently supported in container/i,
  /not supported in mp4/i,
  /tag .* incompatible with output codec/i,
  /muxer does not support/i,
];

function abortError(): DOMException {
  return new DOMException('The operation was aborted', 'AbortError');
}

async function resolveFfmpegLocation(host: HostPlatform, customPath: string): Promise<string | undefined> {
  const resolved = await resolveManagedBinary(host, 'ffmpeg', customPath);
  return resolved === 'ffmpeg' ? undefined : resolved;
}

export function createYtDlp(deps: YtDlpDeps): YtDlp {
  const { hostPlatform: host, settingsStore } = deps;

  async function resolveCookieArgs(scenario: YtDlpScenario, cookieSource: CookieSource) {
    if (cookieSource.mode === 'extension' && !(await settingsStore.syncedCookies.isSynced())) {
      throw new YtDlpError(
        classifyFailure({
          scenario,
          cookieSource,
          syncedCookiesMissing: true,
          errorCode: undefined,
          output: '',
        }),
      );
    }
    return cookieArgs(cookieSource, settingsStore.syncedCookies.filePath);
  }

  return {
    async inspect(url, options = {}) {
      const { signal } = options;
      if (signal?.aborted) throw abortError();
      const config = await settingsStore.getConfig();
      const { cookieSource } = config;
      const argv = inspectArgv({
        url,
        nodeExecutable: host.nodeExecutable,
        cookieArgs: await resolveCookieArgs('inspect', cookieSource),
      });
      try {
        const binary = await resolveManagedBinary(host, 'yt-dlp', config.binaries.ytDlpPath);
        const { stdout } = await host.commands.execFile(binary, argv, {
          signal,
          timeout: 60_000,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        });
        return stdout;
      } catch (err) {
        if (signal?.aborted) throw abortError();
        const { errorCode, output } = processOutput(err);
        throw new YtDlpError(
          classifyFailure({ scenario: 'inspect', cookieSource, syncedCookiesMissing: false, errorCode, output }),
        );
      }
    },

    async download(request, options = {}) {
      const { signal } = options;
      if (signal?.aborted) throw abortError();
      const config = await settingsStore.getConfig();
      const { cookieSource } = config;
      const binary = await resolveManagedBinary(host, 'yt-dlp', config.binaries.ytDlpPath);
      const baseArgs = {
        url: request.url,
        qualityHeight: request.qualityHeight,
        subtitleTrack: request.subtitleTrack,
        outputTemplate: path.join(request.outputDir, `${request.baseFileName}.%(ext)s`),
        nodeExecutable: host.nodeExecutable,
        ffmpegLocation: await resolveFfmpegLocation(host, config.binaries.ffmpegPath),
        cookieArgs: await resolveCookieArgs('download', cookieSource),
      };
      let merged: YtDlpContainer | undefined;
      const onLine = (line: string) => {
        const progress = parseProgressLine(line);
        if (progress) {
          options.onProgress?.(progress);
          return;
        }
        const container = MERGED_CONTAINER_RE.exec(line.trim())?.[1]?.toLowerCase();
        if (container === 'mp4' || container === 'mkv') merged = container;
      };
      const attempt = (mergeOutputFormat: string) =>
        runStreamed(host, binary, downloadArgv({ ...baseArgs, mergeOutputFormat }), {
          cwd: request.outputDir,
          signal,
          onLine,
        });

      const fail = (errorCode: unknown, output: string) =>
        new YtDlpError(
          classifyFailure({ scenario: 'download', cookieSource, syncedCookiesMissing: false, errorCode, output }),
        );

      let requested: YtDlpContainer = 'mp4';
      let run: StreamedRun;
      try {
        run = await attempt('mp4/mkv');
        if (run.exitCode !== 0 && !signal?.aborted && MP4_INCOMPATIBLE_PATTERNS.some((re) => re.test(run.output))) {
          requested = 'mkv';
          merged = undefined;
          run = await attempt('mkv');
        }
      } catch (err) {
        if (signal?.aborted) throw abortError();
        const { errorCode, output } = processOutput(err);
        throw fail(errorCode, output);
      }
      if (signal?.aborted) throw abortError();
      if (run.exitCode !== 0) throw fail(undefined, run.output);
      return { container: merged ?? requested };
    },

    async testCookies(overrides = {}) {
      const { signal } = overrides;
      const config = await settingsStore.getConfig();
      const cookieSource = overrides.cookieSource ?? config.cookieSource;
      const ytDlpPath = overrides.ytDlpPath?.trim() || config.binaries.ytDlpPath;
      const { mode } = cookieSource;

      let args: string[];
      try {
        args = cookieTestArgv({
          nodeExecutable: host.nodeExecutable,
          cookieArgs: await resolveCookieArgs('cookieTest', cookieSource),
        });
      } catch (err) {
        if (err instanceof YtDlpError) return { ok: false, mode, failure: err.failure, latencyMs: 0 };
        throw err;
      }

      const startedAt = host.clock.now();
      try {
        const binary = await resolveManagedBinary(host, 'yt-dlp', ytDlpPath);
        await host.commands.execFile(binary, args, { signal, timeout: 30_000, windowsHide: true });
        return {
          ok: true,
          mode,
          message: cookieTestSuccessMessage(cookieSource),
          latencyMs: host.clock.now() - startedAt,
        };
      } catch (err) {
        if (signal?.aborted) throw abortError();
        const { errorCode, output } = processOutput(err);
        return {
          ok: false,
          mode,
          failure: classifyFailure({
            scenario: 'cookieTest',
            cookieSource,
            syncedCookiesMissing: false,
            errorCode,
            output,
          }),
          latencyMs: host.clock.now() - startedAt,
        };
      }
    },
  };
}
