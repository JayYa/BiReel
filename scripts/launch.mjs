// Cross-platform BiReel launcher, invoked by the per-platform shells
// (BiReel.cmd, BiReel.command, BiReel.sh) after they have checked that node
// and pnpm exist. Plain JavaScript on purpose: it runs before dependencies are
// installed, so it must work with a bare `node`.
//
// Flow: install dependencies on first run, rebuild when the build is missing
// or out of date (or `--rebuild` is passed), then start the server in this
// process so stopping the launcher stops the server.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isBuildStale } from './build-staleness.mjs';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

/** @param {string} message */
function log(message) {
  console.log(`[BiReel] ${message}`);
}

/** @param {string} message */
function fail(message) {
  console.error(`[BiReel] ${message}`);
  process.exit(1);
}

/** @param {string[]} args */
function runPnpm(args) {
  // pnpm is a .cmd shim on Windows, which Node only spawns through a shell.
  const result = spawnSync('pnpm', args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  return result.status === 0;
}

async function main() {
  // Reads process directly: runs before install/build, so the server's HostPlatform seam isn't available.
  process.chdir(rootDir);
  let forceRebuild = process.argv.slice(2).includes('--rebuild');

  if (!existsSync(join(rootDir, 'node_modules'))) {
    log('首次启动，正在安装依赖...');
    if (!runPnpm(['install', '--frozen-lockfile'])) {
      fail('依赖安装失败，请检查 pnpm 与网络环境。');
    }
    forceRebuild = true;
  }

  if (isBuildStale({ rootDir, force: forceRebuild })) {
    log('正在构建本地 Web 应用...');
    if (!runPnpm(['run', 'build'])) {
      fail('构建失败，请查看上方错误信息。');
    }
  }

  log('正在启动本地服务并打开浏览器...');
  await import(pathToFileURL(join(rootDir, 'dist', 'server', 'index.js')).href);
}

main().catch((err) => {
  console.error('[BiReel] 启动失败：', err);
  process.exit(1);
});
