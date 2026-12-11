import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { die, fetchJson, sleep } from './runtime.mjs';

export const FAKE_YT_DLP_VERSION = '2099.01.01';
const fakesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fakes');

export function upstreamPaths(scratch) {
  return {
    bin: path.join(scratch, 'bin'),
    ytDlpLog: path.join(scratch, 'fake-yt-dlp.log'),
    deepSeekLog: path.join(scratch, 'mock-deepseek.log'),
    deepSeekPortFile: path.join(scratch, 'mock-deepseek.port'),
  };
}

function findCsc() {
  const root = path.join(process.env.WINDIR ?? 'C:/Windows', 'Microsoft.NET');
  for (const fw of ['Framework64', 'Framework']) {
    const csc = path.join(root, fw, 'v4.0.30319', 'csc.exe');
    if (existsSync(csc)) return csc;
  }
  return null;
}

function installFakeYtDlp(bin) {
  mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') {
    const csc = findCsc();
    if (!csc)
      die('--mock-upstreams needs the .NET Framework 4 csc.exe (ships with Windows) to build the fake yt-dlp.exe');
    const exe = path.join(bin, 'yt-dlp.exe');
    const r = spawnSync(csc, ['/nologo', '/optimize', `/out:${exe}`, path.join(fakesDir, 'YtDlpShim.cs')], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.status !== 0) die(`csc failed to build the fake yt-dlp:\n${r.stdout}${r.stderr}`);
    return exe;
  }
  const sh = path.join(bin, 'yt-dlp');
  writeFileSync(sh, '#!/bin/sh\nexec "$BIREEL_VERIFY_NODE" "$BIREEL_VERIFY_FAKE_YTDLP" "$@"\n');
  chmodSync(sh, 0o755);
  return sh;
}

export function applyMockUpstreamEnv(scratch, baseEnv) {
  const u = upstreamPaths(scratch);
  const env = { ...baseEnv };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${u.bin}${path.delimiter}${env[pathKey] ?? ''}`;
  env.BIREEL_VERIFY_NODE = process.execPath;
  env.BIREEL_VERIFY_FAKE_YTDLP = path.join(fakesDir, 'fake-yt-dlp.mjs');
  env.BIREEL_VERIFY_FAKE_LOG = u.ytDlpLog;
  return env;
}

export async function startMockUpstreams(scratch, state, baseEnv) {
  const u = upstreamPaths(scratch);
  state.fakeYtDlp = installFakeYtDlp(u.bin);

  rmSync(u.deepSeekPortFile, { force: true });
  const out = openSync(u.deepSeekLog, 'a');
  const mock = spawn(process.execPath, [path.join(fakesDir, 'mock-deepseek.mjs'), u.deepSeekPortFile, u.deepSeekLog], {
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  mock.unref();
  state.mockDeepSeekPid = mock.pid;
  for (let i = 0; i < 50 && !existsSync(u.deepSeekPortFile); i += 1) await sleep(100);
  if (!existsSync(u.deepSeekPortFile)) die(`mock DeepSeek did not start; see ${u.deepSeekLog}`);
  state.mockDeepSeekUrl = `http://127.0.0.1:${readFileSync(u.deepSeekPortFile, 'utf8').trim()}`;
  state.mockUpstreams = true;

  return applyMockUpstreamEnv(scratch, baseEnv);
}

export async function assertMockUpstreams(state, environmentCheck) {
  const yt = environmentCheck.ytDlp ?? {};
  const resolved = yt.resolvedPath ?? yt.path ?? '';
  const problems = [];
  if (yt.version !== FAKE_YT_DLP_VERSION)
    problems.push(`server's yt-dlp reports version ${yt.version}, not the fake ${FAKE_YT_DLP_VERSION}`);
  if (resolved && path.resolve(resolved).toLowerCase() !== path.resolve(state.fakeYtDlp).toLowerCase())
    problems.push(`server resolves yt-dlp to ${resolved}, not ${state.fakeYtDlp}`);
  try {
    const h = await fetchJson(`${state.mockDeepSeekUrl}/health`);
    if (h.body.app !== 'bireel-verify-mock-deepseek')
      problems.push(`mock DeepSeek identity: ${JSON.stringify(h.body)}`);
  } catch (err) {
    problems.push(`mock DeepSeek unreachable at ${state.mockDeepSeekUrl}: ${err.message}`);
  }
  return problems;
}
