import type { CookieSource, CookiesTestResponse, YtDlpFailure } from '../../shared/types.js';
import { getBrowserDisplayLabel } from '../cookies.js';
import { resolveManagedBinary } from '../hostAdapter.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SettingsStore } from '../settingsStore.js';
import { cookieArgs, cookieTestArgv, inspectArgv } from './argv.js';
import { classifyFailure, processOutput, type YtDlpScenario } from './failures.js';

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

export interface CookieTestOverrides {
  cookieSource?: CookieSource;
  ytDlpPath?: string;
  signal?: AbortSignal;
}

export type CookieTestResult = CookiesTestResponse;

export interface YtDlp {
  inspect(url: string, options?: { signal?: AbortSignal }): Promise<string>;
  testCookies(overrides?: CookieTestOverrides): Promise<CookieTestResult>;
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

function abortError(): DOMException {
  return new DOMException('The operation was aborted', 'AbortError');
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
