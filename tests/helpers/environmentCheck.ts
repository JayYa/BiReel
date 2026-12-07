import { expect } from 'vitest';
import type { HostAdapter } from '../../src/server/hostAdapter.js';
import { createEnvironmentCheck } from '../../src/server/environmentCheck/index.js';
import { isEnvironmentCheckResult } from '../../src/shared/payloadGuards.js';
import type { AppConfig, EnvironmentCheckResult, HostPlatformName } from '../../src/shared/types.js';
import { createFakeClock, type FakeClock } from './fakeClock.js';
import { readJson } from './narrow.js';
import { createFakeHostAdapter, type TestAppHarness } from './testEnv.js';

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
    binaries: { ytDlpPath: overrides.ytDlpPath ?? '', ffmpegPath: overrides.ffmpegPath ?? '' },
    cookieSource: { mode: 'none' },
    cookieMigrationNotice: false,
  };
}

export function environmentCheckWith(
  options: {
    hostOverrides?: Partial<HostAdapter>;
    baseHostAdapter?: HostAdapter;
    config?: AppConfig;
    platform?: HostPlatformName;
    clock?: FakeClock;
  } = {},
) {
  const { adapter, calls } = createFakeHostAdapter(options.hostOverrides, options.baseHostAdapter);
  const config = options.config ?? stubConfig();
  const environmentCheck = createEnvironmentCheck({
    hostAdapter: adapter,
    readConfig: async () => config,
    hostPlatform: { platform: options.platform ?? 'linux', clock: options.clock ?? createFakeClock() },
  });
  return { environmentCheck, calls };
}

export const cached = { refreshLatestRelease: false };
export const refreshed = { refreshLatestRelease: true };

export function missingTool(binary: string) {
  return async () => ({ available: false, version: null, resolvedPath: binary, error: 'not found' });
}

export function ffmpegReporting(version: string) {
  return async (customPath?: string) => ({ available: true, version, resolvedPath: customPath || 'ffmpeg' });
}

export function ytDlpReporting(version: string) {
  return async (customPath?: string) => ({ available: true, version, resolvedPath: customPath || 'yt-dlp' });
}

export function latestRelease(version: string | null) {
  return async () => version;
}

export async function fetchEnvironmentCheck(app: TestAppHarness, query = ''): Promise<EnvironmentCheckResult> {
  const res = await fetch(`${app.baseUrl}/api/environment-check${query}`);
  expect(res.status).toBe(200);
  return readJson(res, isEnvironmentCheckResult);
}
