import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
import { isHealthResponse } from '../../src/shared/payloadGuards.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('GET /api/health', () => {
  const harnesses: TestAppHarness[] = [];

  const tempRoots: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    for (let tempRoot = tempRoots.pop(); tempRoot !== undefined; tempRoot = tempRoots.pop()) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function placeStub(filePath: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, 'stub', 'utf8');
  }

  it('finds WinGet-installed yt-dlp and ffmpeg through the real binary lookup', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-health-'));
    tempRoots.push(root);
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
        if (command === ytDlp) return { stdout: '2026.08.19\n', stderr: '' };
        if (command === ffmpeg && args[0] === '-version') {
          return { stdout: 'ffmpeg version 9.1-full_build\n', stderr: '' };
        }
        throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      },
    });
    const hostPlatform = createFakeHostPlatform('win32', { env: { LOCALAPPDATA: root }, commands });
    const app = await createTestApp({
      hostPlatform,
      baseHostAdapter: createSystemHostAdapter({ hostPlatform }),
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('ready');
    expect(body.ytDlp).toMatchObject({ available: true, version: '2026.08.19', resolvedPath: ytDlp });
    expect(body.ffmpeg).toMatchObject({ available: true, version: '9.1-full_build', resolvedPath: ffmpeg });
  });

  it('reports ffmpeg missing, not a server error, when the real lookup cannot read the WinGet Packages root', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-health-'));
    tempRoots.push(root);
    const ytDlp = path.join(root, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
    const packagesRoot = path.join(root, 'Microsoft', 'WinGet', 'Packages');
    await placeStub(ytDlp);
    await fs.mkdir(packagesRoot, { recursive: true });
    failFsCallFor('readdir', packagesRoot, 'EACCES');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === ytDlp) return { stdout: '2026.08.19\n', stderr: '' };
        throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      },
    });
    const hostPlatform = createFakeHostPlatform('win32', { env: { LOCALAPPDATA: root }, commands });
    const app = await createTestApp({
      hostPlatform,
      baseHostAdapter: createSystemHostAdapter({ hostPlatform }),
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('missing_dependencies');
    expect(body.ytDlp).toMatchObject({ available: true, resolvedPath: ytDlp });
    expect(body.ffmpeg).toMatchObject({
      available: false,
      version: null,
      resolvedPath: 'ffmpeg',
      error: '未找到可执行文件（ENOENT）',
    });
    expect(body.ffmpeg.installCommand).toBe('winget install Gyan.FFmpeg');
  });

  it('reports both binaries unavailable, not a server error, when the real lookup throws', async () => {
    const adapterHost = createFakeHostPlatform('linux');
    Object.defineProperty(adapterHost, 'homedir', {
      get() {
        throw new Error('homedir unavailable');
      },
    });
    const app = await createTestApp({
      baseHostAdapter: createSystemHostAdapter({ hostPlatform: adapterHost }),
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('missing_dependencies');
    for (const [entry, binary] of [
      [body.ytDlp, 'yt-dlp'],
      [body.ffmpeg, 'ffmpeg'],
    ] as const) {
      expect(entry).toMatchObject({
        available: false,
        version: null,
        resolvedPath: binary,
        error: 'homedir unavailable',
      });
    }
  });

  it('applies hostOverrides on top of the real adapter and still records the probes', async () => {
    const adapterHost = createFakeHostPlatform('linux');
    Object.defineProperty(adapterHost, 'homedir', {
      get() {
        throw new Error('homedir unavailable');
      },
    });
    const app = await createTestApp({
      baseHostAdapter: createSystemHostAdapter({ hostPlatform: adapterHost }),
      hostOverrides: {
        async checkYtDlp() {
          return { available: true, version: '2026.08.19', resolvedPath: '/usr/bin/yt-dlp' };
        },
      },
    });
    harnesses.push(app);

    const body = await readJson(await fetch(`${app.baseUrl}/api/health`), isHealthResponse);

    expect(body.ytDlp).toMatchObject({ available: true, resolvedPath: '/usr/bin/yt-dlp' });
    expect(body.ffmpeg).toMatchObject({ available: false, error: 'homedir unavailable' });
    expect(app.hostCalls.checkYtDlpPaths).toEqual([undefined]);
    expect(app.hostCalls.checkFfmpegPaths).toEqual([undefined]);
  });

  it('reports a rejecting binary check as unavailable and keeps the other results', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFfmpeg() {
          throw new Error('EACCES: lookup failed');
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('missing_dependencies');
    expect(body.ytDlp).toMatchObject({ available: true, version: '2026.08.19' });
    expect(body.ffmpeg).toMatchObject({
      available: false,
      version: null,
      resolvedPath: 'ffmpeg',
      error: 'EACCES: lookup failed',
    });
    expect(body.ffmpeg.installHint).toContain('ffmpeg');
    expect(body.folderPicker).toEqual({ available: true, tool: 'powershell' });
  });

  it('reports the folder picker unavailable when its check rejects', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          throw new Error('spawn which EACCES');
        },
      },
    });
    harnesses.push(app);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('ready');
    expect(body.folderPicker).toEqual({ available: false, tool: null });
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*spawn which EACCES/);
  });

  it('reports ready when both yt-dlp and ffmpeg are detected', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkYtDlp(customPath) {
          return {
            available: true,
            version: '2026.08.19',
            resolvedPath: customPath || 'yt-dlp',
          };
        },
        async checkFfmpeg(customPath) {
          return {
            available: true,
            version: '7.1.1',
            resolvedPath: customPath || 'ffmpeg',
          };
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('ready');
    expect(body.ytDlp.available).toBe(true);
    expect(body.ytDlp.version).toBe('2026.08.19');
    expect(body.ffmpeg.available).toBe(true);
    expect(body.ffmpeg.version).toBe('7.1.1');
  });

  it('reports missing_dependencies with Windows winget install guidance when ffmpeg is absent', async () => {
    const app = await createTestApp({
      hostPlatform: createFakeHostPlatform('win32'),
      hostOverrides: {
        async checkYtDlp(customPath) {
          return {
            available: true,
            version: '2026.08.19',
            resolvedPath: customPath || 'yt-dlp',
          };
        },
        async checkFfmpeg(customPath) {
          return {
            available: false,
            version: null,
            resolvedPath: customPath || 'ffmpeg',
            error: 'ENOENT: ffmpeg not found',
          };
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('missing_dependencies');
    expect(body.ytDlp.available).toBe(true);
    expect(body.ffmpeg.available).toBe(false);
    expect(body.ffmpeg.version).toBeNull();
    expect(body.ffmpeg.installCommand).toContain('winget install Gyan.FFmpeg');
    expect(body.ffmpeg.installHint).toContain('ffmpeg');
  });

  it.each([
    {
      platform: 'win32',
      ytDlpCommand: 'winget install yt-dlp.yt-dlp',
      ffmpegCommand: 'winget install Gyan.FFmpeg',
      ffmpegHint: '`winget install Gyan.FFmpeg`',
    },
    {
      platform: 'darwin',
      ytDlpCommand: 'brew install yt-dlp',
      ffmpegCommand: 'brew install ffmpeg',
      ffmpegHint: '`brew install ffmpeg`',
    },
    {
      platform: 'linux',
      ytDlpCommand: 'pipx install yt-dlp',
      ffmpegCommand: null,
      ffmpegHint: '用发行版包管理器安装（如 `sudo apt install ffmpeg`）',
    },
  ] as const)(
    'reports $platform host platform and its install guidance when both binaries are missing',
    async ({ platform, ytDlpCommand, ffmpegCommand, ffmpegHint }) => {
      const missing = async (customPath?: string) => ({
        available: false,
        version: null,
        resolvedPath: customPath || 'missing',
        error: '未找到可执行文件（ENOENT）',
      });
      const app = await createTestApp({
        hostPlatform: createFakeHostPlatform(platform),
        hostOverrides: { checkYtDlp: missing, checkFfmpeg: missing },
      });
      harnesses.push(app);

      const res = await fetch(`${app.baseUrl}/api/health`);
      const body = await readJson(res, isHealthResponse);

      expect(body.platform).toBe(platform);
      expect(body.ytDlp.installCommand).toBe(ytDlpCommand);
      expect(body.ytDlp.installHint).toContain(`\`${ytDlpCommand}\``);
      expect(body.ffmpeg.installCommand).toBe(ffmpegCommand);
      expect(body.ffmpeg.installHint).toContain(ffmpegHint);
      if (platform !== 'win32') {
        expect(body.ytDlp.installHint).not.toContain('.exe');
        expect(body.ffmpeg.installHint).not.toContain('.exe');
        expect(body.ytDlp.installHint).not.toContain('winget');
      }
    },
  );

  it('uses saved custom binary paths when probing yt-dlp and ffmpeg', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const updateRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        binaries: {
          ytDlpPath: 'C:\\Tools\\yt-dlp.exe',
          ffmpegPath: 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
        },
      }),
    });
    expect(updateRes.status).toBe(200);

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(app.hostCalls.checkYtDlpPaths.at(-1)).toBe('C:\\Tools\\yt-dlp.exe');
    expect(app.hostCalls.checkFfmpegPaths.at(-1)).toBe('C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
    expect(body.ytDlp.customPath).toBe('C:\\Tools\\yt-dlp.exe');
    expect(body.ffmpeg.customPath).toBe('C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
  });
});
