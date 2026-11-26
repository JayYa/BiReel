import { formatStartupHealthLines, startBiReelServer } from './bootstrap.js';

function parsePort(raw: string | undefined): number {
  if (!raw) return 3179;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : 3179;
}

async function main(): Promise<void> {
  const cliArgs = new Set(process.argv.slice(2));
  const noOpen =
    cliArgs.has('--no-open') ||
    process.env.BIREEL_NO_OPEN === '1' ||
    process.env.BIREEL_NO_OPEN === 'true';

  const port = parsePort(process.env.PORT);
  const started = await startBiReelServer({
    port,
    host: '127.0.0.1',
    openBrowser: !noOpen,
    allowPortFallback: !process.env.PORT,
  });

  console.log('');
  console.log('========================================');
  console.log(`  BiReel 本地服务已启动：${started.url}`);
  console.log(`  数据目录：${started.app.dataDir}`);
  for (const line of formatStartupHealthLines(started.health)) {
    console.log(line);
  }
  console.log('  按 Ctrl+C 可停止服务');
  console.log('========================================');
  console.log('');

  const shutdown = async () => {
    await started.app.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((err) => {
  console.error('[BiReel] 启动失败：', err);
  process.exit(1);
});
