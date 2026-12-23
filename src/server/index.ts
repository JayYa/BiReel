import path from 'node:path';
import { outdatedVersionsText } from '../shared/toolVersionBaseline.js';
import type { EnvironmentCheckResult, ManagedBinaryName, ToolCheck } from '../shared/types.js';
import { createApp, type BiReelApp, type CreateAppOptions } from './app.js';
import { currentHostPlatform } from './hostPlatform.js';

interface StartBiReelServerOptions extends CreateAppOptions {
  port?: number;
  host?: string;
  openBrowser?: boolean;
  allowPortFallback?: boolean;
}

interface StartedBiReelServer {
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

function formatStartupEnvironmentCheckLines(environmentCheck: EnvironmentCheckResult): string[] {
  return [startupToolLine('yt-dlp', environmentCheck.ytDlp), startupToolLine('ffmpeg', environmentCheck.ffmpeg)];
}

function resolveDefaultStaticDir(): string {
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

async function startBiReelServer(options: StartBiReelServerOptions = {}): Promise<StartedBiReelServer> {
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

function parsePort(raw: string | undefined): number {
  if (!raw) return 3179;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : 3179;
}

async function main(): Promise<void> {
  const hostPlatform = currentHostPlatform();
  const { env } = hostPlatform;
  const cliArgs = new Set(process.argv.slice(2));
  const noOpen = cliArgs.has('--no-open') || env.BIREEL_NO_OPEN === '1' || env.BIREEL_NO_OPEN === 'true';

  const port = parsePort(env.PORT);
  const started = await startBiReelServer({
    hostPlatform,
    port,
    host: '127.0.0.1',
    openBrowser: !noOpen,
    allowPortFallback: !env.PORT,
  });

  console.log('');
  console.log('========================================');
  console.log(`  BiReel 本地服务已启动：${started.url}`);
  console.log(`  数据目录：${started.app.dataDir}`);
  for (const line of formatStartupEnvironmentCheckLines(started.environmentCheck)) {
    console.log(line);
  }
  console.log('  按 Ctrl+C 可停止服务');
  console.log('========================================');
  console.log('');

  const shutdown = () => {
    started.app.stop().then(
      () => process.exit(0),
      (err: unknown) => {
        console.error('[BiReel] 停止服务失败：', err);
        process.exit(1);
      },
    );
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[BiReel] 启动失败：', err);
  process.exit(1);
});
