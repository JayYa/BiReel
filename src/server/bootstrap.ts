import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    : `  yt-dlp：未检测到（可执行 ${health.ytDlp.installCommand} 安装，或在设置页配置自定义路径）`;
  const ffmpegLine = health.ffmpeg.available
    ? `  ffmpeg：已就绪（${health.ffmpeg.version ?? '未知版本'}）`
    : `  ffmpeg：未检测到（可执行 ${health.ffmpeg.installCommand} 安装，或在设置页配置自定义路径）`;
  return [ytDlpLine, ffmpegLine];
}

export function resolveDefaultStaticDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, '../client');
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
    staticDir,
  });

  let bound: { url: string; port: number };
  try {
    bound = await app.start(requestedPort, host);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (options.allowPortFallback && requestedPort !== 0 && code === 'EADDRINUSE') {
      bound = await app.start(0, host);
    } else {
      throw err;
    }
  }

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
