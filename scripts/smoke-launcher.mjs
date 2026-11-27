// CI smoke check for scripts/launch.mjs: runs the launcher against an existing
// build, waits for the server to report its URL, checks /api/health, then
// stops it. Uses a throwaway data directory and never opens a browser.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TIMEOUT_MS = 60_000;
const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const dataDir = mkdtempSync(join(tmpdir(), 'bireel-smoke-'));

const child = spawn(process.execPath, [join(rootDir, 'scripts', 'launch.mjs')], {
  cwd: rootDir,
  env: { ...process.env, BIREEL_NO_OPEN: '1', BIREEL_DATA_DIR: dataDir, PORT: '0' },
  stdio: ['ignore', 'pipe', 'inherit'],
});

/** @param {number} code @param {string} message */
function finish(code, message) {
  console.log(`[smoke] ${message}`);
  child.kill();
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
  finish(1, `launcher exited early with code ${code}`);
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
