import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { COMPANION_EXTENSION_ORIGIN } from '../../src/server/companionExtension.js';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import { SettingsStore } from '../../src/server/settings/index.js';
import { createYtDlp, type YtDlp } from '../../src/server/ytDlp/index.js';
import type { CookieSource } from '../../src/shared/types.js';
import { createFakeHostPlatform } from './fakeHostPlatform.js';
import { createFakeYtDlp, type FakeYtDlp, type FakeYtDlpHandlers } from './fakeYtDlp.js';

export interface YtDlpModuleHarness {
  ytDlp: YtDlp;
  fake: FakeYtDlp;
  settingsStore: SettingsStore;
  hostPlatform: HostPlatform;
  useCookieSource(cookieSource: CookieSource): Promise<void>;
  syncCookies(): Promise<void>;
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
  const settingsStore = new SettingsStore({
    dataDir,
    defaultDownloadDir: path.join(dataDir, 'downloads'),
    hostPlatform,
  });
  await settingsStore.update({ cookieSource: { mode: 'none' } });
  return {
    ytDlp: createYtDlp({ hostPlatform, settingsStore }),
    fake,
    settingsStore,
    hostPlatform,
    async useCookieSource(cookieSource) {
      await settingsStore.update({ cookieSource });
    },
    async syncCookies() {
      await settingsStore.syncedCookies.receivePush(COMPANION_EXTENSION_ORIGIN, {
        cookies: [
          { domain: '.youtube.com', path: '/', name: 'SID', value: 'synced-sid', secure: true, httpOnly: true },
        ],
      });
    },
    async cleanup() {
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
