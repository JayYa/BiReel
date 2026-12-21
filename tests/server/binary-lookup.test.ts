import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cached, environmentCheckWithHost } from '../helpers/environmentCheck.js';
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

async function pretendFilesExist(paths: string[]): Promise<void> {
  const stub = path.join(await makeTempRoot(), 'stub');
  await placeStub(stub);
  const real = fs.stat.bind(fs);
  vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
    const target = String(args[0]);
    if (paths.includes(target)) {
      args[0] = stub;
      return Reflect.apply(real, fs, args);
    }
    throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${target}'`), { code: 'ENOENT' });
  });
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
  it('finds Homebrew-installed yt-dlp and ffmpeg (no .exe) on darwin', async () => {
    const prefix = await makeTempRoot();
    const ytDlp = `${prefix}/bin/yt-dlp`;
    const ffmpeg = `${prefix}/bin/ffmpeg`;
    await placeStub(ytDlp);
    await placeStub(ffmpeg);
    const host = hostWithOffPathInstalls('darwin', [ytDlp, ffmpeg], {
      env: { HOMEBREW_PREFIX: prefix },
    });

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ytDlp).toMatchObject({ available: true, resolvedPath: ytDlp });
    expect(result.ffmpeg).toMatchObject({ available: true, resolvedPath: ffmpeg });
  });

  it('finds pipx-installed yt-dlp in ~/.local/bin on linux', async () => {
    const home = await makeTempRoot();
    const ytDlp = `${home}/.local/bin/yt-dlp`;
    await placeStub(ytDlp);
    const host = hostWithOffPathInstalls('linux', [ytDlp], { homedir: home });

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ytDlp).toMatchObject({ available: true, resolvedPath: ytDlp });
  });

  it('does not pick up a Windows-style .exe on darwin or linux', async () => {
    const home = await makeTempRoot();
    const exe = `${home}/.local/bin/yt-dlp.exe`;
    await placeStub(exe);
    const host = hostWithOffPathInstalls('linux', [exe], { homedir: home });

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ytDlp).toMatchObject({ available: false, resolvedPath: 'yt-dlp' });
  });

  it.each([
    ['darwin', '/opt/homebrew/bin/ffmpeg'],
    ['darwin', '/usr/local/bin/ffmpeg'],
    ['linux', '/home/tester/.local/bin/ffmpeg'],
  ] as const)('finds ffmpeg in the standard %s install directory %s', async (platform, installed) => {
    await pretendFilesExist([installed]);
    const host = hostWithOffPathInstalls(platform, [installed], {});

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ffmpeg).toMatchObject({ available: true, resolvedPath: installed });
  });
});

describe('yt-dlp download gets --ffmpeg-location from the fallback lookup', () => {
  async function spawnedDownloadArgs(host: HostPlatform, ytDlpPath: string) {
    const h = await createYtDlpModuleHarness({ download: () => ({}) }, { hostPlatform: host });
    try {
      h.useBinaries({ ytDlpPath });
      await h.ytDlp.download(
        {
          url: 'https://www.youtube.com/watch?v=abc12345678',
          qualityHeight: 720,
          subtitleTrack: null,
          outputDir: h.dataDir,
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

  it('omits --ffmpeg-location on win32 when no ffmpeg is installed anywhere', async () => {
    const home = await makeTempRoot();
    const host = hostWithOffPathInstalls('win32', [], { homedir: home, env: {} });

    const args = await spawnedDownloadArgs(host, 'C:\\Tools\\yt-dlp.exe');

    expect(args).not.toContain('--ffmpeg-location');
  });
});

describe('Environment Check through the real WinGet lookup', () => {
  it('finds WinGet-installed yt-dlp and ffmpeg', async () => {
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
    const commands = createFakeCommandRunner({
      async execFile(command, args) {
        if (command === ytDlp) return { stdout: '2026.08.19\r\n', stderr: '' };
        if (command === ffmpeg && args[0] === '-version') {
          return {
            stdout: 'ffmpeg version 9.1-full_build Copyright (c) 2000-2026 the FFmpeg developers\r\n',
            stderr: '',
          };
        }
        throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      },
    });
    const hostPlatform = createFakeHostPlatform('win32', { env: { LOCALAPPDATA: root }, commands });
    const { environmentCheck } = environmentCheckWithHost(hostPlatform);

    const result = await environmentCheck.run(cached);

    expect(result.status).toBe('ready');
    expect(result.ytDlp).toMatchObject({ available: true, version: '2026.08.19', resolvedPath: ytDlp });
    expect(result.ffmpeg).toMatchObject({ available: true, version: '9.1-full_build', resolvedPath: ffmpeg });
  });

  it('reports ffmpeg missing when the WinGet Packages root cannot be read', async () => {
    const root = await makeTempRoot();
    const ytDlp = path.join(root, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
    const packagesRoot = path.join(root, 'Microsoft', 'WinGet', 'Packages');
    await placeStub(ytDlp);
    await fs.mkdir(packagesRoot, { recursive: true });
    failFsCallFor('readdir', packagesRoot, 'EACCES');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === ytDlp) return { stdout: '2026.08.19\n', stderr: '' };
        throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      },
    });
    const hostPlatform = createFakeHostPlatform('win32', { env: { LOCALAPPDATA: root }, commands });
    const { environmentCheck } = environmentCheckWithHost(hostPlatform);

    const result = await environmentCheck.run(cached);

    expect(result.status).toBe('tools_missing');
    expect(result.ytDlp).toMatchObject({ available: true, resolvedPath: ytDlp });
    expect(result.ffmpeg).toMatchObject({
      available: false,
      version: null,
      resolvedPath: 'ffmpeg',
      error: '未找到可执行文件（ENOENT）',
    });
    expect(result.ffmpeg.installCommand).toBe('winget install Gyan.FFmpeg');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*Packages.*EACCES/);
  });

  it('does not warn when the WinGet Packages root does not exist', async () => {
    const root = await makeTempRoot();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = hostWithOffPathInstalls('win32', [], { env: { LOCALAPPDATA: root } });

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ffmpeg).toMatchObject({ available: false });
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

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ffmpeg).toMatchObject({ available: true, resolvedPath: ffmpeg });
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

    const result = await environmentCheckWithHost(host).environmentCheck.run(cached);
    expect(result.ffmpeg).toMatchObject({ available: true, resolvedPath: ffmpeg });
  });
});
