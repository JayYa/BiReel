import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SCRATCH_ROOT = path.join(os.tmpdir(), 'bireel-verify');
const EVIDENCE_ROOT = path.join(os.tmpdir(), 'bireel-verify-evidence');

const rawArgv = process.argv.slice(2);
const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
export const command = argv[0];
const rest = argv.slice(1);
export const opts = {};
export const positional = [];
for (let i = 0; i < rest.length; i += 1) {
  const a = rest[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) opts[key] = true;
    else {
      opts[key] = next;
      i += 1;
    }
  } else positional.push(a);
}

export function die(msg, code = 1) {
  console.error(`[bireel-verify] ${msg}`);
  process.exit(code);
}
export function log(msg) {
  console.log(`[bireel-verify] ${msg}`);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function runId() {
  const id = opts.run ?? process.env.BIREEL_VERIFY_RUN;
  if (!id || id === true) die('missing --run <id> (or BIREEL_VERIFY_RUN)');
  if (!/^[\w.-]+$/.test(id)) die('run id may only contain letters, digits, _ . -');
  return id;
}
export function paths(id) {
  const scratch = path.join(SCRATCH_ROOT, id);
  return {
    scratch,
    data: path.join(scratch, 'data'),
    downloads: path.join(scratch, 'downloads'),
    profile: path.join(scratch, 'browser-profile'),
    serverLog: path.join(scratch, 'server.log'),
    browserLog: path.join(scratch, 'browser.log'),
    state: path.join(scratch, 'state.json'),
    evidence: path.join(EVIDENCE_ROOT, id),
  };
}
export function readState(id) {
  const p = paths(id).state;
  if (!existsSync(p)) die(`no state for run "${id}" (${p}); run launch first`);
  return JSON.parse(readFileSync(p, 'utf8'));
}
export function writeState(id, state) {
  writeFileSync(paths(id).state, JSON.stringify(state, null, 2));
}
export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}
export function killTree(pid) {
  if (!pidAlive(pid)) return false;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
  }
  return true;
}

export function findBrowser() {
  if (process.env.BIREEL_VERIFY_BROWSER) return process.env.BIREEL_VERIFY_BROWSER;
  const candidates =
    process.platform === 'win32'
      ? [
          'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
          'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
          'C:/Program Files/Google/Chrome/Application/chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  const found = candidates.find((c) => existsSync(c));
  if (!found) die('no Chromium-family browser found; set BIREEL_VERIFY_BROWSER to its executable');
  return found;
}

export async function fetchJson(url, timeoutMs = 3000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return { status: res.status, body: await res.json() };
}
