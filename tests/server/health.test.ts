import { afterEach, describe, expect, it } from 'vitest';
import type { HealthResponse } from '../../src/shared/types.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('GET /api/health', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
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
    const body = (await res.json()) as HealthResponse;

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
    const body = (await res.json()) as HealthResponse;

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
      // Package managers differ per distro, so no single command is offered for copying.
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
      const body = (await res.json()) as HealthResponse;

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
    const body = (await res.json()) as HealthResponse;

    expect(app.hostCalls.checkYtDlpPaths.at(-1)).toBe('C:\\Tools\\yt-dlp.exe');
    expect(app.hostCalls.checkFfmpegPaths.at(-1)).toBe('C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
    expect(body.ytDlp.customPath).toBe('C:\\Tools\\yt-dlp.exe');
    expect(body.ffmpeg.customPath).toBe('C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
  });
});
