import fs from 'node:fs/promises';
import { createServer, Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatStartupEnvironmentCheckLines, startBiReelServer } from '../../src/server/bootstrap.js';
import { latestRelease } from '../helpers/environmentCheck.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeDesktopShell } from '../helpers/fakeDesktopShell.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import {
  binaryNotFound,
  ffmpegReporting,
  withFakeManagedBinaries,
  ytDlpReporting,
} from '../helpers/fakeManagedBinaries.js';
import { freeFetchSafePort, listenOnFetchSafePort } from '../helpers/ports.js';

const currentYtDlpRelease = latestRelease('2026.08.19');

describe('BiReel server startup and static hosting', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (let cleanup = cleanups.pop(); cleanup; cleanup = cleanups.pop()) {
      await cleanup();
    }
  });

  it('serves built frontend static files, runs startup yt-dlp/ffmpeg Environment Check, and opens the default browser on startup', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const staticDir = path.join(tmpRoot, 'client');
    const dataDir = path.join(tmpRoot, 'appdata');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body><div id="root">BiReel Static</div></body></html>',
      'utf8',
    );

    const desktopShell = createFakeDesktopShell();
    const { hostPlatform, probes } = withFakeManagedBinaries(createFakeHostPlatform('win32'), {
      ffmpeg: binaryNotFound,
    });

    const started = await startBiReelServer({
      dataDir,
      staticDir,
      desktopShell,
      hostPlatform,
      fetchLatestYtDlpRelease: currentYtDlpRelease,
      port: await freeFetchSafePort(),
      host: '127.0.0.1',
      openBrowser: true,
    });

    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    expect(desktopShell.calls.openedBrowsers).toEqual([started.url]);
    expect(probes.ytDlpPaths).toHaveLength(1);
    expect(probes.ffmpegPaths).toHaveLength(1);
    expect(started.environmentCheck.status).toBe('tools_missing');
    expect(started.environmentCheck.ytDlp.available).toBe(true);
    expect(started.environmentCheck.ffmpeg.available).toBe(false);

    const lines = formatStartupEnvironmentCheckLines(started.environmentCheck);
    expect(lines.join('\n')).toContain('yt-dlp');
    expect(lines.join('\n')).toContain('2026.08.19');
    expect(lines.join('\n')).toContain('ffmpeg');
    expect(lines.join('\n')).toContain('winget install Gyan.FFmpeg');

    const htmlRes = await fetch(started.url);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('BiReel Static');

    const environmentCheckRes = await fetch(`${started.url}/api/environment-check`);
    expect(environmentCheckRes.status).toBe(200);
  });

  it.each([
    ['darwin', ['brew install yt-dlp', 'brew install ffmpeg']],
    ['linux', ['pipx install yt-dlp', '用发行版包管理器安装（如 sudo apt install ffmpeg）']],
  ] as const)('prints %s install guidance in the startup console summary', async (platform, expectedGuidance) => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const desktopShell = createFakeDesktopShell();
    const { hostPlatform } = withFakeManagedBinaries(createFakeHostPlatform(platform), {
      ytDlp: binaryNotFound,
      ffmpeg: binaryNotFound,
    });
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      desktopShell,
      hostPlatform,
      fetchLatestYtDlpRelease: currentYtDlpRelease,
      port: await freeFetchSafePort(),
      host: '127.0.0.1',
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    const text = formatStartupEnvironmentCheckLines(started.environmentCheck).join('\n');
    for (const guidance of expectedGuidance) {
      expect(text).toContain(guidance);
    }
    expect(text).not.toContain('winget');
  });

  it('flags an outdated ffmpeg with the minimum version and upgrade guidance in the startup console summary', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const desktopShell = createFakeDesktopShell();
    const { hostPlatform } = withFakeManagedBinaries(createFakeHostPlatform('win32'), {
      ffmpeg: ffmpegReporting('4.4.2'),
    });
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      desktopShell,
      hostPlatform,
      fetchLatestYtDlpRelease: currentYtDlpRelease,
      port: await freeFetchSafePort(),
      host: '127.0.0.1',
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    const [ytDlpLine, ffmpegLine] = formatStartupEnvironmentCheckLines(started.environmentCheck);
    expect(ffmpegLine).toContain('4.4.2');
    expect(ffmpegLine).toContain('最低版本 5.0');
    expect(ffmpegLine).toContain('winget upgrade Gyan.FFmpeg');
    expect(ffmpegLine).toContain('如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级');
    expect(ytDlpLine).not.toContain('升级');
  });

  it('flags an outdated yt-dlp with the latest release and upgrade command in the startup console summary', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const desktopShell = createFakeDesktopShell();
    const { hostPlatform } = withFakeManagedBinaries(createFakeHostPlatform('darwin'), {
      ytDlp: ytDlpReporting('2025.06.30'),
    });
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      desktopShell,
      hostPlatform,
      fetchLatestYtDlpRelease: latestRelease('2025.11.12'),
      port: await freeFetchSafePort(),
      host: '127.0.0.1',
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    const [ytDlpLine] = formatStartupEnvironmentCheckLines(started.environmentCheck);
    expect(ytDlpLine).toContain('2025.06.30');
    expect(ytDlpLine).toContain('最新版本 2025.11.12');
    expect(ytDlpLine).toContain('brew upgrade yt-dlp');
    expect(ytDlpLine).toContain('独立 exe 版可运行 yt-dlp -U 自更新');
  });

  it('says the yt-dlp verdict is a release date estimate in the startup console summary when GitHub is unreachable', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const desktopShell = createFakeDesktopShell();
    const { hostPlatform } = withFakeManagedBinaries(createFakeHostPlatform('darwin', { clock: createFakeClock() }), {
      ytDlp: ytDlpReporting('2025.06.30'),
    });
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      desktopShell,
      hostPlatform,
      fetchLatestYtDlpRelease: latestRelease(null),
      port: await freeFetchSafePort(),
      host: '127.0.0.1',
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    const [ytDlpLine] = formatStartupEnvironmentCheckLines(started.environmentCheck);
    expect(ytDlpLine).toContain('2025.06.30');
    expect(ytDlpLine).toContain('无法获取最新版本，按发布日期估算');
    expect(ytDlpLine).toContain('brew upgrade yt-dlp');
  });
  it('falls back to the next available port within the probe span when the requested port is taken', async () => {
    const blocker = createServer();
    const takenPort = await listenOnFetchSafePort(blocker);
    cleanups.push(() => closeServer(blocker));

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const desktopShell = createFakeDesktopShell();
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      desktopShell,
      hostPlatform: withFakeManagedBinaries(createFakeHostPlatform('linux')).hostPlatform,
      fetchLatestYtDlpRelease: currentYtDlpRelease,
      port: takenPort,
      host: '127.0.0.1',
      allowPortFallback: true,
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    expect(started.port).toBeGreaterThan(takenPort);
    expect(started.port).toBeLessThanOrEqual(Math.min(65535, takenPort + 20));
  });

  it('probes 3179–3199 and falls back to a random port when Windows reserves that range with EACCES', async () => {
    const attemptedPorts: number[] = [];
    const listenSpy = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (
      this: Server,
      ...args: readonly unknown[]
    ) {
      const first = args[0];
      if (typeof first === 'number') {
        attemptedPorts.push(first);
        if (first >= 3179 && first <= 3199) {
          queueMicrotask(() => {
            this.emit('error', Object.assign(new Error(`listen EACCES 127.0.0.1:${first}`), { code: 'EACCES' }));
          });
          return this;
        }
      }
      listenSpy.mockRestore();
      return this.listen(0, '127.0.0.1');
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(async () => {
      listenSpy.mockRestore();
      warnSpy.mockRestore();
    });

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const desktopShell = createFakeDesktopShell();
    const started = await startBiReelServer({
      dataDir: path.join(tmpRoot, 'appdata'),
      staticDir: path.join(tmpRoot, 'client'),
      desktopShell,
      hostPlatform: withFakeManagedBinaries(createFakeHostPlatform('win32')).hostPlatform,
      fetchLatestYtDlpRelease: currentYtDlpRelease,
      port: 3179,
      host: '127.0.0.1',
      allowPortFallback: true,
    });
    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    expect(attemptedPorts).toEqual([...Array.from({ length: 21 }, (_, idx) => 3179 + idx), 0]);
    expect(started.port).toBeGreaterThan(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('3179–3199'));

    const environmentCheckRes = await fetch(`${started.url}/api/environment-check`);
    expect(environmentCheckRes.status).toBe(200);
  });
});

function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}
