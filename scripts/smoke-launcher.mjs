import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TIMEOUT_MS = 60_000;
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const dataDir = mkdtempSync(join(tmpdir(), 'bireel-smoke-'));

const isWindows = process.platform === 'win32';

function shellCommand() {
  if (isWindows) return ['cmd.exe', ['/d', '/c', '.\\BiReel.cmd']];
  if (process.platform === 'darwin') return [join(rootDir, 'BiReel.command'), []];
  return [join(rootDir, 'BiReel.sh'), []];
}

const [command, args] = shellCommand();
console.log(`[smoke] starting ${[command, ...args].join(' ')}`);
const child = spawn(command, args, {
  cwd: rootDir,
  env: { ...process.env, BIREEL_NO_OPEN: '1', BIREEL_DATA_DIR: dataDir, PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
  detached: !isWindows,
});

function stopProcessTree() {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch (err) {
      if (err?.code !== 'ESRCH') throw err;
    }
  }
}

function finish(code, message) {
  console.log(`[smoke] ${message}`);
  stopProcessTree();
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch (err) {
    if (err?.code !== 'EBUSY' && err?.code !== 'EPERM') {
      console.warn(`[smoke] could not remove ${dataDir} (${err?.code ?? err})`);
    }
  }
  process.exit(code);
}

const timer = setTimeout(() => finish(1, `launcher did not start within ${TIMEOUT_MS} ms`), TIMEOUT_MS);

child.on('exit', (code) => {
  clearTimeout(timer);
  finish(1, `${command} exited early with code ${code}`);
});

let output = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  output += chunk;
  const match = /http:\/\/127\.0\.0\.1:\d+(?=\s)/.exec(output);
  if (!match) return;
  child.stdout.removeAllListeners('data');
  child.stdout.resume();
  checkEnvironmentCheck(match[0]).catch((err) =>
    finish(1, `Environment Check crashed: ${err instanceof Error ? err.message : String(err)}`),
  );
});

async function checkEnvironmentCheck(url) {
  clearTimeout(timer);
  child.removeAllListeners('exit');
  try {
    const res = await fetch(`${url}/api/environment-check`);
    if (!res.ok) return finish(1, `GET /api/environment-check returned ${res.status}`);
    finish(0, `launcher started and /api/environment-check responded ${res.status}`);
  } catch (err) {
    finish(1, `GET /api/environment-check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
