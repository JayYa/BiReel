import { expect } from 'vitest';
import { createEnvironmentCheck, type FetchLatestYtDlpRelease } from '../../src/server/environmentCheck/index.js';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import { isEnvironmentCheckResult } from '../../src/shared/payloadGuards.js';
import type { AppConfig, EnvironmentCheckResult, HostPlatformName } from '../../src/shared/types.js';
import { createFakeClock, type FakeClock } from './fakeClock.js';
import { readJson } from './narrow.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';
import { withFakeManagedBinaries, type FakeManagedBinaries } from './fakeManagedBinaries.js';
import type { TestAppHarness } from './testEnv.js';

interface ConfigOverrides {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  ytDlpPath?: string;
  ffmpegPath?: string;
}

export function stubConfig(overrides: ConfigOverrides = {}): AppConfig {
  return {
    version: 1,
    defaultDownloadDir: '/downloads',
    deepseek: {
      apiKey: overrides.apiKey ?? 'sk-test-key',
      baseUrl: overrides.baseUrl ?? 'https://api.deepseek.com',
      model: overrides.model ?? 'deepseek-flash',
    },
    binaries: {
      ytDlpPath: overrides.ytDlpPath ?? '',
      ffmpegPath: overrides.ffmpegPath ?? '',
    },
    cookieSource: { mode: 'none' },
    cookieMigrationNotice: false,
  };
}

interface EnvironmentCheckCommonOptions {
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
  config?: AppConfig;
}

export function environmentCheckWithHost(hostPlatform: HostPlatform, options: EnvironmentCheckCommonOptions = {}) {
  const calls = { latestYtDlpReleaseFetches: 0 };
  const fetchLatest = options.fetchLatestYtDlpRelease ?? latestRelease('2026.08.19');
  const config = options.config ?? stubConfig();
  const environmentCheck = createEnvironmentCheck({
    readConfig: async () => config,
    hostPlatform,
    fetchLatestYtDlpRelease: () => {
      calls.latestYtDlpReleaseFetches += 1;
      return fetchLatest();
    },
  });
  return { environmentCheck, calls };
}

export function environmentCheckWith(
  options: EnvironmentCheckCommonOptions & {
    binaries?: FakeManagedBinaries;
    platform?: HostPlatformName;
    clock?: FakeClock;
  } = {},
) {
  const base = createFakeHostPlatform(options.platform ?? 'linux', {
    clock: options.clock ?? createFakeClock(),
  });
  const { hostPlatform, probes } = withFakeManagedBinaries(base, options.binaries);
  const { environmentCheck, calls } = environmentCheckWithHost(hostPlatform, options);
  return {
    environmentCheck,
    calls: {
      probes,
      get latestYtDlpReleaseFetches() {
        return calls.latestYtDlpReleaseFetches;
      },
    },
  };
}

export const cached = { refreshLatestRelease: false };
export const refreshed = { refreshLatestRelease: true };

export function latestRelease(version: string | null): FetchLatestYtDlpRelease {
  return async () => version;
}

export async function fetchEnvironmentCheck(app: TestAppHarness, query = ''): Promise<EnvironmentCheckResult> {
  const res = await fetch(`${app.baseUrl}/api/environment-check${query}`);
  expect(res.status).toBe(200);
  return readJson(res, isEnvironmentCheckResult);
}
