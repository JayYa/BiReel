import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSystemHostAdapter, fallbackBinaryCandidates } from '../../src/server/hostAdapter.js';
import type { HostPlatform, HostPlatformName } from '../../src/server/hostPlatform.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { createYtDlpModuleHarness } from '../helpers/ytDlpModule.js';

const tempRoots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

async function makeTempRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-lookup-'));
  tempRoots.push(root);
  return root;
}

async function placeStub(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, 'stub', 'utf8');
}

function hostWithOffPathInstalls(
  platform: HostPlatformName,
  installed: string[],
  overrides: Partial<Omit<HostPlatform, 'platform' | 'commands'>>,
) {
  const commands = createFakeCommandRunner({
    async execFile(command, args) {
      if (installed.includes(command)) {
        return { stdout: args[0] === '-version' ? 'ffmpeg version 7.1.1\n' : '2026.08.19\n', stderr: '' };
      }
      throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
    },
  });
  return createFakeHostPlatform(platform, { ...overrides, commands });
}

describe('Fallback lookup of yt-dlp / ffmpeg installed outside PATH', () => {
  it('finds WinGet-installed yt-dlp.exe and ffmpeg.exe on win32', async () => {
    const root = await makeTempRoot();
    const ytDlp = path.join(root, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
    const ffmpeg = path.join(
      root,
      'Microsoft',
      'WinGet',
      'Packages',
      'Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe',
      'ffmpeg-9.1-full_build',
      'bin',
      'ffmpeg.exe',
    );
    await placeStub(ytDlp);
    await placeStub(ffmpeg);
    const host = hostWithOffPathInstalls('win32', [ytDlp, ffmpeg], { env: { LOCALAPPDATA: root } });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkYtDlp()).resolves.toMatchObject({ available: true, resolvedPath: ytDlp });
    await expect(adapter.checkFfmpeg()).resolves.toMatchObject({ available: true, resolvedPath: ffmpeg });
  });

  it('finds Homebrew-installed yt-dlp and ffmpeg (no .exe) on darwin', async () => {
    const prefix = await makeTempRoot();
    const ytDlp = `${prefix}/bin/yt-dlp`;
    const ffmpeg = `${prefix}/bin/ffmpeg`;
    await placeStub(ytDlp);
    await placeStub(ffmpeg);
    const host = hostWithOffPathInstalls('darwin', [ytDlp, ffmpeg], {
      env: { HOMEBREW_PREFIX: prefix },
    });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkYtDlp()).resolves.toMatchObject({ available: true, resolvedPath: ytDlp });
    await expect(adapter.checkFfmpeg()).resolves.toMatchObject({ available: true, resolvedPath: ffmpeg });
  });

  it('finds pipx-installed yt-dlp in ~/.local/bin on linux', async () => {
    const home = await makeTempRoot();
    const ytDlp = `${home}/.local/bin/yt-dlp`;
    await placeStub(ytDlp);
    const host = hostWithOffPathInstalls('linux', [ytDlp], { homedir: home });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkYtDlp()).resolves.toMatchObject({ available: true, resolvedPath: ytDlp });
  });

  it('does not pick up a Windows-style .exe on darwin or linux', async () => {
    const home = await makeTempRoot();
    const exe = `${home}/.local/bin/yt-dlp.exe`;
    await placeStub(exe);
    const host = hostWithOffPathInstalls('linux', [exe], { homedir: home });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkYtDlp()).resolves.toMatchObject({ available: false, resolvedPath: 'yt-dlp' });
  });

  it.each([
    ['darwin', ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']],
    ['linux', ['/home/tester/.local/bin/ffmpeg']],
  ] as const)('checks the standard %s install directories', (platform, expected) => {
    expect(fallbackBinaryCandidates('ffmpeg', createFakeHostPlatform(platform))).toEqual(
      expect.arrayContaining([...expected]),
    );
  });
});

describe('yt-dlp download gets --ffmpeg-location from the fallback lookup', () => {
  async function spawnedDownloadArgs(host: HostPlatform, ytDlpPath: string) {
    const h = await createYtDlpModuleHarness({ download: () => ({}) }, { hostPlatform: host });
    try {
      await h.settingsStore.update({ binaries: { ytDlpPath } });
      await h.ytDlp.download(
        {
          url: 'https://www.youtube.com/watch?v=abc12345678',
          qualityHeight: 720,
          subtitleTrack: null,
          outputDir: h.settingsStore.dataDir,
          baseFileName: 'clip',
          inspectionSnapshotVideoId: null,
        },
        { signal: new AbortController().signal, onProgress: () => {} },
      );
      return h.fake.calls[0]?.argv ?? [];
    } finally {
      await h.cleanup();
    }
  }

  it('passes the WinGet ffmpeg.exe on win32', async () => {
    const root = await makeTempRoot();
    const ffmpeg = path.join(root, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe');
    await placeStub(ffmpeg);
    const host = hostWithOffPathInstalls('win32', [], { env: { LOCALAPPDATA: root } });

    const args = await spawnedDownloadArgs(host, 'C:\\Tools\\yt-dlp.exe');

    expect(args[args.indexOf('--ffmpeg-location') + 1]).toBe(ffmpeg);
  });

  it('passes the Homebrew ffmpeg on darwin', async () => {
    const prefix = await makeTempRoot();
    const ffmpeg = `${prefix}/bin/ffmpeg`;
    await placeStub(ffmpeg);
    const host = hostWithOffPathInstalls('darwin', [], { env: { HOMEBREW_PREFIX: prefix } });

    const args = await spawnedDownloadArgs(host, '/opt/homebrew/bin/yt-dlp');

    expect(args[args.indexOf('--ffmpeg-location') + 1]).toBe(ffmpeg);
  });

  it('passes ~/.local/bin/ffmpeg on linux', async () => {
    const home = await makeTempRoot();
    const ffmpeg = `${home}/.local/bin/ffmpeg`;
    await placeStub(ffmpeg);
    const host = hostWithOffPathInstalls('linux', [], { homedir: home });

    const args = await spawnedDownloadArgs(host, '/usr/bin/yt-dlp');

    expect(args[args.indexOf('--ffmpeg-location') + 1]).toBe(ffmpeg);
  });

  it('omits --ffmpeg-location when ffmpeg is on PATH, leaving yt-dlp to find it', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command, args) {
        if (command === 'which' && args[0] === 'ffmpeg') return { stdout: '/usr/bin/ffmpeg\n', stderr: '' };
        throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      },
    });
    const host = createFakeHostPlatform('linux', { commands });

    const args = await spawnedDownloadArgs(host, '/usr/bin/yt-dlp');

    expect(args).not.toContain('--ffmpeg-location');
  });

  it.each(['win32', 'darwin', 'linux'] as const)(
    'omits --ffmpeg-location on %s when no ffmpeg is installed anywhere',
    async (platform) => {
      const home = await makeTempRoot();
      const host = hostWithOffPathInstalls(platform, [], { homedir: home, env: {} });

      const ytDlpPath = platform === 'win32' ? 'C:\\Tools\\yt-dlp.exe' : '/usr/bin/yt-dlp';
      const args = await spawnedDownloadArgs(host, ytDlpPath);

      expect(args).not.toContain('--ffmpeg-location');
    },
  );
});

describe('WinGet package scan errors', () => {
  it('warns about an unexpected error reading the WinGet Packages root and reports ffmpeg as missing', async () => {
    const root = await makeTempRoot();
    const packagesRoot = path.join(root, 'Microsoft', 'WinGet', 'Packages');
    await fs.mkdir(packagesRoot, { recursive: true });
    failFsCallFor('readdir', packagesRoot, 'EACCES');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = hostWithOffPathInstalls('win32', [], { env: { LOCALAPPDATA: root } });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkFfmpeg()).resolves.toMatchObject({ available: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*Packages.*EACCES/);
  });

  it('does not warn when the WinGet Packages root does not exist', async () => {
    const root = await makeTempRoot();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = hostWithOffPathInstalls('win32', [], { env: { LOCALAPPDATA: root } });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkFfmpeg()).resolves.toMatchObject({ available: false });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns about an unexpected error reading one WinGet package directory and keeps scanning', async () => {
    const root = await makeTempRoot();
    const packagesRoot = path.join(root, 'Microsoft', 'WinGet', 'Packages');
    const brokenPkg = path.join(packagesRoot, 'Broken.FFmpeg');
    const ffmpeg = path.join(packagesRoot, 'Gyan.FFmpeg', 'ffmpeg-9.1-full_build', 'bin', 'ffmpeg.exe');
    await fs.mkdir(brokenPkg, { recursive: true });
    await placeStub(ffmpeg);
    failFsCallFor('readdir', brokenPkg, 'EIO');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = hostWithOffPathInstalls('win32', [ffmpeg], { env: { LOCALAPPDATA: root } });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkFfmpeg()).resolves.toMatchObject({ available: true, resolvedPath: ffmpeg });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*Broken\.FFmpeg.*EIO/);
  });

  it('skips a WinGet package directory that has vanished or is unreadable', async () => {
    const root = await makeTempRoot();
    const packagesRoot = path.join(root, 'Microsoft', 'WinGet', 'Packages');
    const lockedPkg = path.join(packagesRoot, 'Locked.FFmpeg');
    const ffmpeg = path.join(packagesRoot, 'Gyan.FFmpeg', 'ffmpeg-9.1-full_build', 'bin', 'ffmpeg.exe');
    await fs.mkdir(lockedPkg, { recursive: true });
    await placeStub(ffmpeg);
    failFsCallFor('readdir', lockedPkg, 'EPERM');
    const host = hostWithOffPathInstalls('win32', [ffmpeg], { env: { LOCALAPPDATA: root } });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkFfmpeg()).resolves.toMatchObject({ available: true, resolvedPath: ffmpeg });
  });
});

describe('Binary checks never reject', () => {
  function hostWhoseFallbackLookupThrows() {
    const host = hostWithOffPathInstalls('linux', [], {});
    Object.defineProperty(host, 'homedir', {
      get() {
        throw new Error('homedir unavailable');
      },
    });
    return host;
  }

  it.each(['checkYtDlp', 'checkFfmpeg'] as const)(
    '%s reports the binary unavailable when the fallback lookup throws',
    async (check) => {
      const adapter = createSystemHostAdapter({ hostPlatform: hostWhoseFallbackLookupThrows() });
      const binary = check === 'checkYtDlp' ? 'yt-dlp' : 'ffmpeg';

      await expect(adapter[check]()).resolves.toEqual({
        available: false,
        version: null,
        resolvedPath: binary,
        error: 'homedir unavailable',
      });
    },
  );
});
