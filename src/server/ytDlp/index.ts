import type { CookieSource, YtDlpFailure } from '../../shared/types.js';
import { resolveManagedBinary } from '../hostAdapter.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SettingsStore } from '../settingsStore.js';
import { cookieArgs, inspectArgv } from './argv.js';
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

export interface YtDlp {
  inspect(url: string, options?: { signal?: AbortSignal }): Promise<string>;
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
  };
}
