// CI smoke check for the launchers: starts this OS's shell (BiReel.cmd on
// Windows, BiReel.command on macOS, BiReel.sh on Linux), which hands off to
// scripts/launch.mjs against the existing build. Waits for the server to report
// its URL, checks /api/health, then stops the whole process tree. Uses a
// throwaway data directory and a random port, and never opens a browser.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TIMEOUT_MS = 60_000;
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const dataDir = mkdtempSync(join(tmpdir(), 'bireel-smoke-'));

const isWindows = process.platform === 'win32';

/** @returns {[string, string[]]} */
function shellCommand() {
  if (isWindows) return ['cmd.exe', ['/d', '/c', '.\\BiReel.cmd']];
  // Run the files directly so their shebang and git-recorded executable bit are exercised.
  if (process.platform === 'darwin') return [join(rootDir, 'BiReel.command'), []];
  return [join(rootDir, 'BiReel.sh'), []];
}

const [command, args] = shellCommand();
console.log(`[smoke] starting ${[command, ...args].join(' ')}`);
const child = spawn(command, args, {
  cwd: rootDir,
  env: { ...process.env, BIREEL_NO_OPEN: '1', BIREEL_DATA_DIR: dataDir, PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
  // On POSIX, give the shell its own process group so the server it starts is stopped too.
  detached: !isWindows,
});

/** Stops the shell and the Node launcher/server it started. */
function stopProcessTree() {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // The process group is already gone.
    }
  }
}

/** @param {number} code @param {string} message */
function finish(code, message) {
  console.log(`[smoke] ${message}`);
  stopProcessTree();
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // The killed server may still hold files open on Windows; the OS temp dir is fine.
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
  void checkHealth(match[0]);
});

/** @param {string} url */
async function checkHealth(url) {
  clearTimeout(timer);
  child.removeAllListeners('exit');
  try {
    const res = await fetch(`${url}/api/health`);
    if (!res.ok) return finish(1, `GET /api/health returned ${res.status}`);
    finish(0, `launcher started and /api/health responded ${res.status}`);
  } catch (err) {
    finish(1, `GET /api/health failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
