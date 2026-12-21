import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { cached, environmentCheckWithHost } from '../helpers/environmentCheck.js';
import { systemCommandRunner, type HostPlatform } from '../../src/server/hostPlatform.js';
import { SettingsStore } from '../../src/server/settings/index.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeDesktopShell } from '../helpers/fakeDesktopShell.js';

it('reports command cancellation as AbortError even when the process tree is terminated externally', async () => {
  const controller = new AbortController();
  const pending = systemCommandRunner.execFile(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], {
    signal: controller.signal,
    windowsHide: true,
  });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
});

describe('Managed binary probing with injected host platform', () => {
  it.each([
    ['win32', 'where.exe', 'C:\\Tools\\yt-dlp.exe'],
    ['darwin', 'which', '/opt/homebrew/bin/yt-dlp'],
    ['linux', 'which', '/usr/bin/yt-dlp'],
  ] as const)(
    'looks up yt-dlp on %s with %s and reports the resolved path',
    async (platform, lookupCommand, foundPath) => {
      const commands = createFakeCommandRunner({
        async execFile(command, args) {
          if (command === lookupCommand && args[0] === 'yt-dlp') {
            return { stdout: `${foundPath}\r\n`, stderr: '' };
          }
          if (command === foundPath) {
            return { stdout: '2026.08.19\n', stderr: '' };
          }
          throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
        },
      });
      const host = createFakeHostPlatform(platform, { commands });
      const { environmentCheck } = environmentCheckWithHost(host);
      const result = await environmentCheck.run(cached);

      expect(result.ytDlp).toMatchObject({ available: true, version: '2026.08.19', resolvedPath: foundPath });
      expect(commands.commands).toContainEqual(expect.objectContaining({ command: lookupCommand, args: ['yt-dlp'] }));
    },
  );
});

describe('Default directories with injected host platform', () => {
  function defaultDataDir(host: HostPlatform): string {
    return new SettingsStore({ hostPlatform: host }).dataDir;
  }

  it('uses BIREEL_DATA_DIR from the host environment over the platform default', () => {
    const override = path.join(os.tmpdir(), 'bireel-custom-data');
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const host = createFakeHostPlatform(platform, {
        env: { BIREEL_DATA_DIR: ` ${override} `, XDG_CONFIG_HOME: path.join(os.tmpdir(), 'xdg') },
      });
      expect(defaultDataDir(host)).toBe(path.resolve(override));
    }
  });

  it('uses %APPDATA% on win32 and falls back to AppData/Roaming under the host home directory', () => {
    const home = path.join(os.tmpdir(), 'home-win');
    const appData = path.join(os.tmpdir(), 'roaming');
    const xdg = path.join(os.tmpdir(), 'xdg');
    expect(
      defaultDataDir(
        createFakeHostPlatform('win32', { homedir: home, env: { APPDATA: appData, XDG_CONFIG_HOME: xdg } }),
      ),
    ).toBe(path.join(appData, 'BiReel'));
    expect(defaultDataDir(createFakeHostPlatform('win32', { homedir: home }))).toBe(
      path.join(home, 'AppData', 'Roaming', 'BiReel'),
    );
  });

  it('lets SettingsStore and createApp resolve their default directories from the host', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-host-'));
    try {
      const host = createFakeHostPlatform('linux', {
        homedir: path.join(root, 'home'),
        env: { BIREEL_DATA_DIR: path.join(root, 'data') },
      });

      const store = new SettingsStore({ hostPlatform: host });
      expect(store.dataDir).toBe(path.join(root, 'data'));
      expect((await store.getPublicSettings()).defaultDownloadDir).toBe(path.join(root, 'home', 'Downloads', 'BiReel'));

      const app = createApp({ hostPlatform: host, desktopShell: createFakeDesktopShell() });
      expect(app.dataDir).toBe(path.join(root, 'data'));
      expect((await app.settingsStore.getPublicSettings()).defaultDownloadDir).toBe(
        path.join(root, 'home', 'Downloads', 'BiReel'),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('builds the system DesktopShell in createApp from the injected host', async () => {
    const host = createFakeHostPlatform('darwin', {
      env: { BIREEL_DATA_DIR: path.join(os.tmpdir(), 'bireel-unused') },
    });
    const app = createApp({ hostPlatform: host });

    await app.desktopShell.openBrowser('http://127.0.0.1:3179');

    expect(host.commands.commands.map((c) => c.command)).toEqual(['open']);
  });
});
