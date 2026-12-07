import { formatStartupEnvironmentCheckLines, startBiReelServer } from './bootstrap.js';
import { currentHostPlatform } from './hostPlatform.js';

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
