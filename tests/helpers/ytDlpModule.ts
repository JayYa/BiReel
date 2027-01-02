import { createManagedTools } from '../../src/server/tools/index.js';
import { stubConfig } from './environmentCheck.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import { createYtDlp, type YtDlp, type YtDlpSettings } from '../../src/server/ytDlp/index.js';
import type { CookieSource } from '../../src/shared/types.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';
import { createFakeYtDlp, type FakeYtDlp, type FakeYtDlpHandlers } from './fakeYtDlp.js';

export interface YtDlpModuleHarness {
  ytDlp: YtDlp;
  fake: FakeYtDlp;
  dataDir: string;
  hostPlatform: HostPlatform;
  settingsReadCount: number;
  useCookieSource(cookieSource: CookieSource): void;
  useBinaries(binaries: { ytDlpPath?: string; ffmpegPath?: string }): void;
  syncCookies(): Promise<string>;
  cleanup(): Promise<void>;
}

export async function createYtDlpModuleHarness(
  handlers: FakeYtDlpHandlers = {},
  options: { hostPlatform?: HostPlatform } = {},
): Promise<YtDlpModuleHarness> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-ytdlp-'));
  const fake = createFakeYtDlp(handlers);
  const base = options.hostPlatform ?? createFakeHostPlatform('linux');
  const hostPlatform: HostPlatform = { ...base, commands: fake.wrap(base.commands) };
  const settings: YtDlpSettings = {
    cookieSource: { mode: 'none' },
    syncedCookiesFile: null,
    ytDlpPath: '',
    ffmpegPath: '',
  };
  let settingsReadCount = 0;

  return {
    ytDlp: createYtDlp({
      tools: createManagedTools({ hostPlatform, readConfig: async () => stubConfig(settings) }),
      dataDir,
      hostPlatform,
      readSettings: async () => {
        settingsReadCount += 1;
        return structuredClone(settings);
      },
    }),
    fake,
    dataDir,
    hostPlatform,
    get settingsReadCount() {
      return settingsReadCount;
    },
    useCookieSource(cookieSource) {
      settings.cookieSource = structuredClone(cookieSource);
    },
    useBinaries(binaries) {
      if (binaries.ytDlpPath !== undefined) settings.ytDlpPath = binaries.ytDlpPath;
      if (binaries.ffmpegPath !== undefined) settings.ffmpegPath = binaries.ffmpegPath;
    },
    async syncCookies() {
      const filePath = path.join(dataDir, 'synced-cookies.txt');
      await fs.writeFile(
        filePath,
        '# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsynced-sid\n',
        'utf8',
      );
      settings.syncedCookiesFile = filePath;
      return filePath;
    },
    async cleanup() {
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
