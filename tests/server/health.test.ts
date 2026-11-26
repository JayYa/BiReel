import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findWindowsFallbackBinary } from '../../src/server/hostAdapter.js';
import type { HealthResponse } from '../../src/shared/types.js';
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

  it('finds WinGet-installed ffmpeg.exe and yt-dlp.exe even before PATH reloads', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-winget-'));
    try {
      const wingetFfmpeg = path.join(
        tempRoot,
        'Microsoft',
        'WinGet',
        'Packages',
        'Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe',
        'ffmpeg-9.1-full_build',
        'bin',
        'ffmpeg.exe',
      );
      await fs.mkdir(path.dirname(wingetFfmpeg), { recursive: true });
      await fs.writeFile(wingetFfmpeg, 'stub', 'utf8');

      const wingetYtDlpLink = path.join(tempRoot, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
      await fs.mkdir(path.dirname(wingetYtDlpLink), { recursive: true });
      await fs.writeFile(wingetYtDlpLink, 'stub', 'utf8');

      const foundFfmpeg = await findWindowsFallbackBinary('ffmpeg', { localAppData: tempRoot });
      const foundYtDlp = await findWindowsFallbackBinary('yt-dlp', { localAppData: tempRoot });

      expect(foundFfmpeg).toBe(wingetFfmpeg);
      expect(foundYtDlp).toBe(wingetYtDlpLink);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
