import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  };
}
