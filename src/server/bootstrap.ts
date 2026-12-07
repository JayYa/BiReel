import path from 'node:path';
import { outdatedVersionsText } from '../shared/toolVersionBaseline.js';
import type { EnvironmentCheckResult, ManagedBinaryName, ToolCheck } from '../shared/types.js';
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
  environmentCheck: EnvironmentCheckResult;
}

function startupToolLine(name: ManagedBinaryName, binary: ToolCheck): string {
  if (!binary.available) return `  ${name}：未检测到（可${binary.installInstruction}，或在设置页配置自定义路径）`;
  if (!binary.outdated) return `  ${name}：已就绪（${binary.version ?? '未知版本'}）`;
  const versions = outdatedVersionsText(binary.version, binary.versionBaseline);
  return `  ${name}：可更新（${versions}；可${binary.upgradeInstruction}。${binary.upgradeNote}）`;
}

export function formatStartupEnvironmentCheckLines(environmentCheck: EnvironmentCheckResult): string[] {
  return [startupToolLine('yt-dlp', environmentCheck.ytDlp), startupToolLine('ffmpeg', environmentCheck.ffmpeg)];
}

export function resolveDefaultStaticDir(): string {
  return path.resolve(import.meta.dirname, '../client');
}

const COMPANION_PROBE_SPAN = 20;

function isPortUnavailable(err: unknown): boolean {
  return err instanceof Error && 'code' in err && (err.code === 'EADDRINUSE' || err.code === 'EACCES');
}

async function startWithPortFallback(
  app: BiReelApp,
  requestedPort: number,
  host: string,
  allowPortFallback: boolean,
): Promise<{ url: string; port: number }> {
  if (!allowPortFallback || requestedPort === 0) return app.start(requestedPort, host);
  const lastPort = Math.min(65535, requestedPort + COMPANION_PROBE_SPAN);
  for (let port = requestedPort; port <= lastPort; port += 1) {
    try {
      return await app.start(port, host);
    } catch (err) {
      if (!isPortUnavailable(err)) throw err;
    }
  }
  console.warn(
    `[BiReel] 端口 ${requestedPort}–${lastPort} 均不可用，改用随机端口；配套扩展找不到这个端口，Cookie 无法同步。`,
  );
  return app.start(0, host);
}

export async function startBiReelServer(options: StartBiReelServerOptions = {}): Promise<StartedBiReelServer> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 3179;
  const staticDir = options.staticDir ?? resolveDefaultStaticDir();

  const app = createApp({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    desktopShell: options.desktopShell,
    hostPlatform: options.hostPlatform,
    fetchLatestYtDlpRelease: options.fetchLatestYtDlpRelease,
    staticDir,
  });

  const bound = await startWithPortFallback(app, requestedPort, host, options.allowPortFallback ?? false);

  const environmentCheck = await app.environmentCheck.run({ refreshLatestRelease: false });

  if (options.openBrowser) {
    try {
      await app.desktopShell.openBrowser(bound.url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[BiReel] 自动打开浏览器失败，请手动访问 ${bound.url}：${message}`);
    }
  }

  return {
    app,
    url: bound.url,
    port: bound.port,
    environmentCheck,
  };
}
