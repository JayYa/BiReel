import { createManagedTools, type FetchLatestYtDlpRelease } from '../../src/server/tools/index.js';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import type { AppConfig, HostPlatformName } from '../../src/shared/types.js';
import { createFakeClock, type FakeClock } from './fakeClock.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';
import { withFakeManagedBinaries, type FakeManagedBinaries } from './fakeManagedBinaries.js';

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

interface ManagedToolsOptions {
  hasActiveToolStage?: () => Promise<boolean>;
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
  config?: AppConfig;
}

function managedToolsWithHost(hostPlatform: HostPlatform, options: ManagedToolsOptions = {}) {
  const calls = { latestYtDlpReleaseFetches: 0 };
  const fetchLatest = options.fetchLatestYtDlpRelease ?? latestRelease('2026.08.19');
  const config = options.config ?? stubConfig();
  const tools = createManagedTools({
    hasActiveToolStage: options.hasActiveToolStage,
    readConfig: async () => config,
    hostPlatform,
    fetchLatestYtDlpRelease: () => {
      calls.latestYtDlpReleaseFetches += 1;
      return fetchLatest();
    },
  });
  return { tools, calls };
}

export function managedToolsWith(
  options: ManagedToolsOptions & {
    binaries?: FakeManagedBinaries;
    platform?: HostPlatformName;
    clock?: FakeClock;
  } = {},
) {
  const base = createFakeHostPlatform(options.platform ?? 'linux', {
    clock: options.clock ?? createFakeClock(),
  });
  const { hostPlatform, probes } = withFakeManagedBinaries(base, options.binaries);
  const { tools, calls } = managedToolsWithHost(hostPlatform, options);
  return {
    tools,
    calls: {
      probes,
      get latestYtDlpReleaseFetches() {
        return calls.latestYtDlpReleaseFetches;
      },
    },
  };
}

export const cached = { refreshLatestRelease: false };

export function latestRelease(version: string | null): FetchLatestYtDlpRelease {
  return async () => version;
}
