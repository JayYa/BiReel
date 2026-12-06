import path from 'node:path';
import type { BinaryHealth, HealthResponse, ManagedBinaryName, ToolVersionBaseline } from '../shared/types.js';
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

function outdatedBaselineText(baseline: ToolVersionBaseline | null): string {
  if (baseline === null) return '版本过旧';
  if (baseline.kind === 'minimum') return `低于最低版本 ${baseline.version}`;
  if (baseline.isEstimate || baseline.version === null) return '无法获取最新版本，按发布日期估算已过期';
  return `最新版本 ${baseline.version}`;
}

function startupToolLine(name: ManagedBinaryName, binary: BinaryHealth): string {
  if (!binary.available) return `  ${name}：未检测到（可${binary.installInstruction}，或在设置页配置自定义路径）`;
  const version = binary.version ?? '未知版本';
  if (!binary.outdated) return `  ${name}：已就绪（${version}）`;
  return `  ${name}：可更新（${version}，${outdatedBaselineText(binary.versionBaseline)}；可${binary.upgradeInstruction}）`;
}

export function formatStartupHealthLines(health: HealthResponse): string[] {
  return [startupToolLine('yt-dlp', health.ytDlp), startupToolLine('ffmpeg', health.ffmpeg)];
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
    hostAdapter: options.hostAdapter,
    hostPlatform: options.hostPlatform,
    staticDir,
  });

  const bound = await startWithPortFallback(app, requestedPort, host, options.allowPortFallback ?? false);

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
