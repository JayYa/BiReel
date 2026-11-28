import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
import { validateSafeVideoFolderForDeletion } from '../../src/server/mediaFiles.js';
import {
  resolveDefaultDataDir,
  resolveDefaultDownloadDir,
  SettingsStore,
} from '../../src/server/settingsStore.js';
import {
  createFakeCommandRunner,
  createFakeHostPlatform,
  type FakeChildProcess,
} from '../helpers/fakeHostPlatform.js';
import { createFakeHostAdapter } from '../helpers/testEnv.js';

describe('System HostAdapter with injected host platform', () => {
  it.each([
    ['win32', 'explorer.exe'],
    ['darwin', 'open'],
    ['linux', 'xdg-open'],
  ] as const)('opens a folder on %s with %s', async (platform, expectedCommand) => {
    const host = createFakeHostPlatform(platform);
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await adapter.openFolder(os.tmpdir());

    expect(host.commands.commands.map((c) => [c.command, c.args])).toEqual([
      [expectedCommand, [os.tmpdir()]],
    ]);
  });

  it.each([
    ['win32', 'cmd.exe', ['/c', 'start', '', 'http://127.0.0.1:3179/']],
    ['darwin', 'open', ['http://127.0.0.1:3179/']],
    ['linux', 'xdg-open', ['http://127.0.0.1:3179/']],
  ] as const)('opens the browser on %s with %s', async (platform, expectedCommand, expectedArgs) => {
    const host = createFakeHostPlatform(platform);
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await adapter.openBrowser('http://127.0.0.1:3179');

    expect(host.commands.commands.map((c) => [c.command, c.args])).toEqual([
      [expectedCommand, expectedArgs],
    ]);
  });

  it('terminates a cancelled download on win32 by killing the process tree with taskkill', async () => {
    const host = createFakeHostPlatform('win32');
    const adapter = createSystemHostAdapter({ hostPlatform: host });
    const controller = new AbortController();

    const download = adapter.downloadWithYtDlp({
      args: ['https://www.youtube.com/watch?v=abc12345678'],
      ytDlpPath: 'C:\\Tools\\yt-dlp.exe',
      ffmpegPath: 'C:\\Tools\\ffmpeg.exe',
      signal: controller.signal,
    });
    await expect.poll(() => host.commands.children.length).toBe(1);
    const ytDlp = host.commands.children[0]!;
    controller.abort();
    ytDlp.finish(1);
    await download;

    const spawned = host.commands.commands.filter((c) => c.kind === 'spawn');
    expect(spawned.map((c) => [c.command, c.args])).toEqual([
      ['C:\\Tools\\yt-dlp.exe', expect.any(Array)],
      ['taskkill.exe', ['/pid', String(ytDlp.pid), '/T', '/F']],
    ]);
    expect(ytDlp.killSignals).toEqual([]);
  });

  it.each([
    ['exits non-zero', (taskkill: FakeChildProcess) => taskkill.finish(128)],
    ['fails to start', (taskkill: FakeChildProcess) => taskkill.emit('error', new Error('spawn taskkill.exe ENOENT'))],
  ] as const)('falls back to killing the download directly on win32 when taskkill %s', async (_label, failTaskkill) => {
    const host = createFakeHostPlatform('win32');
    const adapter = createSystemHostAdapter({ hostPlatform: host });
    const controller = new AbortController();

    const download = adapter.downloadWithYtDlp({
      args: ['https://www.youtube.com/watch?v=abc12345678'],
      ytDlpPath: 'C:\\Tools\\yt-dlp.exe',
      ffmpegPath: 'C:\\Tools\\ffmpeg.exe',
      signal: controller.signal,
    });
    await expect.poll(() => host.commands.children.length).toBe(1);
    const ytDlp = host.commands.children[0]!;
    controller.abort();
    await expect.poll(() => host.commands.children.length).toBe(2);
    failTaskkill(host.commands.children[1]!);
    ytDlp.finish(1);
    await download;

    expect(ytDlp.killSignals).toEqual([undefined]);
  });

  it.each(['darwin', 'linux'] as const)(
    'terminates a cancelled download on %s with SIGTERM',
    async (platform) => {
      const host = createFakeHostPlatform(platform);
      const adapter = createSystemHostAdapter({ hostPlatform: host });
      const controller = new AbortController();

      const download = adapter.downloadWithYtDlp({
        args: ['https://www.youtube.com/watch?v=abc12345678'],
        ytDlpPath: '/usr/local/bin/yt-dlp',
        ffmpegPath: '/usr/local/bin/ffmpeg',
        signal: controller.signal,
      });
      await expect.poll(() => host.commands.children.length).toBe(1);
      const ytDlp = host.commands.children[0]!;
      controller.abort();
      ytDlp.finish(1);
      await download;

      expect(host.commands.commands.filter((c) => c.kind === 'spawn')).toHaveLength(1);
      expect(ytDlp.killSignals).toEqual(['SIGTERM']);
    },
  );

  it.each([
    ['win32', 'where.exe', 'C:\\Tools\\yt-dlp.exe'],
    ['darwin', 'which', '/opt/homebrew/bin/yt-dlp'],
    ['linux', 'which', '/usr/bin/yt-dlp'],
  ] as const)(
    'looks up yt-dlp on %s with %s and reports the resolved path',
    async (platform, lookupCommand, foundPath) => {
      const commands = createFakeCommandRunner({
        async execFile(command) {
          if (command === lookupCommand) {
            return { stdout: `${foundPath}\r\n`, stderr: '' };
          }
          if (command === foundPath) {
            return { stdout: '2026.08.19\n', stderr: '' };
          }
          throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
        },
      });
      const host = createFakeHostPlatform(platform, { commands });
      const adapter = createSystemHostAdapter({ hostPlatform: host });

      const result = await adapter.checkYtDlp();

      expect(result).toEqual({ available: true, version: '2026.08.19', resolvedPath: foundPath });
      expect(commands.commands[0]).toMatchObject({ command: lookupCommand, args: ['yt-dlp'] });
    },
  );

  it('runs the PowerShell folder picker on win32 with the initial directory in its environment', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: 'D:\\Videos\r\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('win32', { env: { PATH: 'C:\\Windows' }, commands });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    const picked = await adapter.pickFolder('D:\\Start');

    expect(picked).toBe('D:\\Videos');
    expect(commands.commands).toHaveLength(1);
    expect(commands.commands[0]).toMatchObject({
      command: 'powershell.exe',
      args: ['-NoProfile', '-STA', '-Command', expect.any(String)],
      options: { env: { PATH: 'C:\\Windows', BIREEL_INITIAL_DIR: 'D:\\Start' } },
    });
  });
});

describe('Default directories with injected host platform', () => {
  it('uses BIREEL_DATA_DIR from the host environment over the platform default', () => {
    const override = path.join(os.tmpdir(), 'bireel-custom-data');
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const host = createFakeHostPlatform(platform, { env: { BIREEL_DATA_DIR: ` ${override} ` } });
      expect(resolveDefaultDataDir(host)).toBe(path.resolve(override));
    }
  });

  it('uses %APPDATA% on win32 and falls back to AppData/Roaming under the host home directory', () => {
    const home = path.join(os.tmpdir(), 'home-win');
    const appData = path.join(os.tmpdir(), 'roaming');
    expect(
      resolveDefaultDataDir(createFakeHostPlatform('win32', { homedir: home, env: { APPDATA: appData } })),
    ).toBe(path.join(appData, 'BiReel'));
    expect(resolveDefaultDataDir(createFakeHostPlatform('win32', { homedir: home }))).toBe(
      path.join(home, 'AppData', 'Roaming', 'BiReel'),
    );
  });

  it('uses ~/.config/BiReel on Linux hosts and ~/Downloads/BiReel for downloads', () => {
    const home = path.join(os.tmpdir(), 'home-posix');
    const host = createFakeHostPlatform('linux', { homedir: home, env: { APPDATA: 'ignored' } });
    expect(resolveDefaultDataDir(host)).toBe(path.join(home, '.config', 'BiReel'));
    expect(resolveDefaultDownloadDir(host)).toBe(path.join(home, 'Downloads', 'BiReel'));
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
      expect((await store.getPublicSettings()).defaultDownloadDir).toBe(
        path.join(root, 'home', 'Downloads', 'BiReel'),
      );

      const app = createApp({ hostPlatform: host, hostAdapter: createFakeHostAdapter().adapter });
      expect(app.dataDir).toBe(path.join(root, 'data'));
      expect((await app.settingsStore.getPublicSettings()).defaultDownloadDir).toBe(
        path.join(root, 'home', 'Downloads', 'BiReel'),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('builds the system HostAdapter in createApp from the injected host', async () => {
    const host = createFakeHostPlatform('darwin', {
      env: { BIREEL_DATA_DIR: path.join(os.tmpdir(), 'bireel-unused') },
    });
    const app = createApp({ hostPlatform: host });

    await app.hostAdapter.openBrowser('http://127.0.0.1:3179');

    expect(host.commands.commands.map((c) => c.command)).toEqual(['open']);
  });
});

describe('Video Folder deletion validation with injected host platform', () => {
  it('protects the injected home directory rather than the real one', () => {
    const home = path.join(os.tmpdir(), 'Fake Home [abc12345678]');
    const host = createFakeHostPlatform('linux', { homedir: home });

    const result = validateSafeVideoFolderForDeletion(home, { videoId: 'abc12345678', hostPlatform: host });

    expect(result.safe).toBe(false);
  });
});
