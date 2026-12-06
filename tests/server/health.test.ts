import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
import { isHealthResponse } from '../../src/shared/payloadGuards.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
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

  async function fetchHealth(app: TestAppHarness) {
    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    return readJson(res, isHealthResponse);
  }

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
    const app = await createTestApp({
      hostPlatform,
      baseHostAdapter: createSystemHostAdapter({ hostPlatform }),
    });
    harnesses.push(app);
    await saveDeepSeekKey(app, 'sk-test-key');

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
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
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
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*Packages.*EACCES/);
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
    await saveDeepSeekKey(app, 'sk-test-key');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await fetch(`${app.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = await readJson(res, isHealthResponse);

    expect(body.status).toBe('ready');
    expect(body.folderPicker).toEqual({ available: false, tool: null });
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*spawn which EACCES/);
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
  describe('Outdated Tool: ffmpeg below the minimum version', () => {
    function ffmpegReporting(version: string) {
      return async (customPath?: string) => ({ available: true, version, resolvedPath: customPath || 'ffmpeg' });
    }

    it.each([
      { version: '4.4.2', outdated: true },
      { version: '5.0', outdated: false },
      { version: '7.1.1-full_build-www.gyan.dev', outdated: false },
      { version: '6.1.1-3ubuntu5', outdated: false },
      { version: '2021-12-31-git-4f3c9f2f03-full_build-www.gyan.dev', outdated: true },
      { version: '2025-01-15-git-4f3c9f2f03-full_build-www.gyan.dev', outdated: false },
      { version: 'N-118250-g2d8b3d9c1a', outdated: false },
    ])('reports ffmpeg $version as outdated=$outdated against minimum 5.0', async ({ version, outdated }) => {
      const app = await createTestApp({ hostOverrides: { checkFfmpeg: ffmpegReporting(version) } });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe(outdated ? 'tools_outdated' : 'ready');
      expect(body.ffmpeg).toMatchObject({
        available: true,
        version,
        outdated,
        versionBaseline: { kind: 'minimum', version: '5.0' },
      });
      expect(body.ytDlp.outdated).toBe(false);
    });

    it('does not report a missing ffmpeg as outdated', async () => {
      const app = await createTestApp({
        hostOverrides: {
          async checkFfmpeg() {
            return { available: false, version: null, resolvedPath: 'ffmpeg', error: 'not found' };
          },
        },
      });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe('missing_dependencies');
      expect(body.ffmpeg.outdated).toBe(false);
    });

    it('stays missing_dependencies when ffmpeg is outdated but yt-dlp is missing', async () => {
      const app = await createTestApp({
        hostOverrides: {
          checkFfmpeg: ffmpegReporting('4.4.2'),
          async checkYtDlp() {
            return { available: false, version: null, resolvedPath: 'yt-dlp', error: 'not found' };
          },
        },
      });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.status).toBe('missing_dependencies');
      expect(body.ffmpeg.outdated).toBe(true);
    });

    it('ranks tools_outdated above translation_unconfigured', async () => {
      const app = await createTestApp({ hostOverrides: { checkFfmpeg: ffmpegReporting('4.4.2') } });
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.status).toBe('tools_outdated');
      expect(body.deepseek.configured).toBe(false);
    });

    it.each([
      {
        platform: 'win32',
        upgradeCommand: 'winget upgrade Gyan.FFmpeg',
        upgradeInstruction: '在终端运行 `winget upgrade Gyan.FFmpeg` 升级',
      },
      {
        platform: 'darwin',
        upgradeCommand: 'brew upgrade ffmpeg',
        upgradeInstruction: '在终端运行 `brew upgrade ffmpeg` 升级',
      },
      {
        platform: 'linux',
        upgradeCommand: null,
        upgradeInstruction: '用发行版包管理器升级（如 `sudo apt upgrade ffmpeg`）',
      },
    ] as const)(
      'gives $platform upgrade guidance for an outdated ffmpeg',
      async ({ platform, upgradeCommand, upgradeInstruction }) => {
        const app = await createTestApp({
          hostPlatform: createFakeHostPlatform(platform),
          hostOverrides: { checkFfmpeg: ffmpegReporting('4.4.2') },
        });
        harnesses.push(app);

        const body = await fetchHealth(app);

        expect(body.ffmpeg).toMatchObject({
          outdated: true,
          upgradeCommand,
          upgradeInstruction,
          upgradeNote: '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。',
        });
      },
    );
  });

  describe('Environment Check status', () => {
    it('is translation_unconfigured when the binaries are usable but no DeepSeek API Key is saved', async () => {
      const app = await createTestApp();
      harnesses.push(app);

      const body = await fetchHealth(app);

      expect(body.status).toBe('translation_unconfigured');
      expect(body.deepseek).toEqual({ configured: false, model: 'deepseek-flash' });
    });

    it('is ready once a DeepSeek API Key is saved alongside usable binaries', async () => {
      const app = await createTestApp();
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe('ready');
      expect(body.deepseek).toEqual({ configured: true, model: 'deepseek-flash' });
    });

    it('is missing_dependencies when a binary is unavailable even with DeepSeek configured', async () => {
      const app = await createTestApp({
        hostOverrides: {
          async checkFfmpeg() {
            return { available: false, version: null, resolvedPath: 'ffmpeg', error: 'not found' };
          },
        },
      });
      harnesses.push(app);
      await saveDeepSeekKey(app, 'sk-test-key');

      const body = await fetchHealth(app);

      expect(body.status).toBe('missing_dependencies');
      expect(body.deepseek.configured).toBe(true);
    });

    it('treats a whitespace-only API Key as not configured', async () => {
      const app = await createTestApp();
      harnesses.push(app);
      await saveDeepSeekKey(app, '   ');

      const body = await fetchHealth(app);

      expect(body.status).toBe('translation_unconfigured');
      expect(body.deepseek.configured).toBe(false);
    });
  });
});
