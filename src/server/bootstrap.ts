import path from 'node:path';
import type { HealthResponse } from '../shared/types.js';
import { createApp, type BiReelApp, type CreateAppOptions } from './app.js';

export interface StartBiReelServerOptions extends CreateAppOptions {
  port?: number;
  host?: string;
  openBrowser?: boolean;
  allowPortFallback?: boolean;
}

export interface StartedBiReelServer {
  app: BiReelApp;
  url: string;
  port: number;
  health: HealthResponse;
}

export function formatStartupHealthLines(health: HealthResponse): string[] {
  const ytDlpLine = health.ytDlp.available
    ? `  yt-dlp：已就绪（${health.ytDlp.version ?? '未知版本'}）`
    : `  yt-dlp：未检测到（可${health.ytDlp.installInstruction}，或在设置页配置自定义路径）`;
  const ffmpegLine = health.ffmpeg.available
    ? `  ffmpeg：已就绪（${health.ffmpeg.version ?? '未知版本'}）`
    : `  ffmpeg：未检测到（可${health.ffmpeg.installInstruction}，或在设置页配置自定义路径）`;
  return [ytDlpLine, ffmpegLine];
}

export function resolveDefaultStaticDir(): string {
  return path.resolve(import.meta.dirname, '../client');
}

const COMPANION_PROBE_LAST_PORT = 3199;

function isAddressInUse(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'EADDRINUSE';
}

async function startWithPortFallback(
  app: BiReelApp,
  requestedPort: number,
  host: string,
  allowPortFallback: boolean,
): Promise<{ url: string; port: number }> {
  if (!allowPortFallback || requestedPort === 0) return app.start(requestedPort, host);
  const lastPort = Math.max(requestedPort, COMPANION_PROBE_LAST_PORT);
  for (let port = requestedPort; port <= lastPort; port += 1) {
    try {
      return await app.start(port, host);
    } catch (err) {
      if (!isAddressInUse(err)) throw err;
    }
  }
  console.warn(
    `[BiReel] 端口 ${requestedPort}–${COMPANION_PROBE_LAST_PORT} 均被占用，改用随机端口；配套扩展找不到这个端口，Cookie 无法同步。`,
  );
  return app.start(0, host);
}

export async function startBiReelServer(
  options: StartBiReelServerOptions = {},
): Promise<StartedBiReelServer> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 3179;
  const staticDir = options.staticDir ?? resolveDefaultStaticDir();

  const app = createApp({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    hostAdapter: options.hostAdapter,
    hostPlatform: options.hostPlatform,
    staticDir,
  });

  const bound = await startWithPortFallback(
    app,
    requestedPort,
    host,
    options.allowPortFallback ?? false,
  );

  const health = await app.checkHealth();

  if (options.openBrowser) {
    try {
      await app.hostAdapter.openBrowser(bound.url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[BiReel] 自动打开浏览器失败，请手动访问 ${bound.url}：${message}`);
    }
  }

  return {
    app,
    url: bound.url,
    port: bound.port,
    health,
  };
}
