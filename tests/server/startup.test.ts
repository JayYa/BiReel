import fs from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatStartupHealthLines, startBiReelServer } from '../../src/server/bootstrap.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeHostAdapter } from '../helpers/testEnv.js';
import { freeFetchSafePort } from '../helpers/ports.js';

describe('BiReel server startup and static hosting', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (let cleanup = cleanups.pop(); cleanup; cleanup = cleanups.pop()) {
      await cleanup();
    }
  });

  it('serves built frontend static files, runs startup yt-dlp/ffmpeg health check, and opens the default browser on startup', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const staticDir = path.join(tmpRoot, 'client');
    const dataDir = path.join(tmpRoot, 'appdata');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body><div id="root">BiReel Static</div></body></html>',
      'utf8',
    );

    const { adapter, calls } = createFakeHostAdapter({
      async checkFfmpeg() {
        return {
          available: false,
          version: null,
          resolvedPath: 'ffmpeg',
          error: '未找到可执行文件（ENOENT）',
        };
      },
    });

    const started = await startBiReelServer({
      dataDir,
      staticDir,
      hostAdapter: adapter,
      hostPlatform: createFakeHostPlatform('win32'),
      port: await freeFetchSafePort(),
      host: '127.0.0.1',
      openBrowser: true,
    });

    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    expect(calls.openedBrowsers).toEqual([started.url]);
    expect(calls.checkYtDlpPaths).toHaveLength(1);
    expect(calls.checkFfmpegPaths).toHaveLength(1);
    expect(started.health.status).toBe('missing_dependencies');
    expect(started.health.ytDlp.available).toBe(true);
    expect(started.health.ffmpeg.available).toBe(false);

    const lines = formatStartupHealthLines(started.health);
    expect(lines.join('\n')).toContain('yt-dlp');
    expect(lines.join('\n')).toContain('2026.08.19');
    expect(lines.join('\n')).toContain('ffmpeg');
    expect(lines.join('\n')).toContain('winget install Gyan.FFmpeg');

    const htmlRes = await fetch(started.url);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('BiReel Static');

    const healthRes = await fetch(`${started.url}/api/health`);
    expect(healthRes.status).toBe(200);
  });

  it.each([
    ['darwin', ['brew install yt-dlp', 'brew install ffmpeg']],
    ['linux', ['pipx install yt-dlp', '用发行版包管理器安装（如 `sudo apt install ffmpeg`）']],
  ] as const)(
    'prints %s install guidance in the startup console summary',
    async (platform, expectedGuidance) => {
      const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
      const missing = async () => ({
        available: false,
        version: null,
        resolvedPath: 'missing',
        error: '未找到可执行文件（ENOENT）',
      });
      const { adapter } = createFakeHostAdapter({ checkYtDlp: missing, checkFfmpeg: missing });
      const started = await startBiReelServer({
        dataDir: path.join(tmpRoot, 'appdata'),
        staticDir: path.join(tmpRoot, 'client'),
        hostAdapter: adapter,
        hostPlatform: createFakeHostPlatform(platform),
        port: await freeFetchSafePort(),
        host: '127.0.0.1',
      });
      cleanups.push(async () => {
        await started.app.stop();
        await fs.rm(tmpRoot, { recursive: true, force: true });
      });

      const text = formatStartupHealthLines(started.health).join('\n');
      for (const guidance of expectedGuidance) {
        expect(text).toContain(guidance);
      }
      expect(text).not.toContain('winget');
    },
  );
  it('falls back to a port the Companion Extension probes when 3179 is taken', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => {
      blocker.once('error', () => resolve());
      blocker.listen(3179, '127.0.0.1', () => resolve());
    });
    cleanups.push(() => closeServer(blocker));

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const { adapter } = createFakeHostAdapter();
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      hostAdapter: adapter,
      hostPlatform: createFakeHostPlatform('linux'),
      port: 3179,
      host: '127.0.0.1',
      allowPortFallback: true,
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    expect(started.port).toBeGreaterThan(3179);
    expect(started.port).toBeLessThanOrEqual(3199);
  });
});

function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}
