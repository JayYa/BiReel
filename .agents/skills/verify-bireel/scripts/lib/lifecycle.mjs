import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { waitFor, withPage } from './cdp.mjs';
import { applyMockUpstreamEnv, assertMockUpstreams, startMockUpstreams, upstreamPaths } from './upstreams.mjs';
import {
  die,
  fetchJson,
  findBrowser,
  killTree,
  log,
  opts,
  paths,
  pidAlive,
  readState,
  repoRoot,
  runId,
  sleep,
  writeState,
} from './runtime.mjs';

async function buildDistIfNeeded() {
  const { isBuildStale } = await import(pathToFileURL(path.join(repoRoot, 'scripts/build-staleness.mjs')).href);
  if (opts.rebuild || isBuildStale({ rootDir: repoRoot })) {
    log('dist is stale or missing; running pnpm run build');
    const b =
      process.platform === 'win32'
        ? spawnSync('pnpm run build', { cwd: repoRoot, stdio: 'inherit', shell: true })
        : spawnSync('pnpm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
    if (b.status !== 0) die('pnpm run build failed');
  }
}

async function startServerAndVerify(id, p, state, serverEnv) {
  const logOffset = existsSync(p.serverLog) ? readFileSync(p.serverLog, 'utf8').length : 0;
  const serverOut = openSync(p.serverLog, 'a');
  const server = spawn(process.execPath, [path.join(repoRoot, 'dist/server/index.js'), '--no-open'], {
    cwd: repoRoot,
    env: serverEnv,
    detached: true,
    stdio: ['ignore', serverOut, serverOut],
    windowsHide: true,
  });
  server.unref();
  state.serverPid = server.pid;
  writeState(id, state);

  let url;
  for (let i = 0; i < 150 && !url; i += 1) {
    await sleep(200);
    const tail = readFileSync(p.serverLog, 'utf8').slice(logOffset);
    const m = /BiReel 本地服务已启动：(http:\/\/127\.0\.0\.1:\d+)/.exec(tail);
    if (m) url = m[1];
    else if (!pidAlive(server.pid)) die(`server exited during startup; see ${p.serverLog}`);
  }
  if (!url) die(`server did not print its ready line within 30s; see ${p.serverLog}`);
  state.url = url;
  writeState(id, state);
  const environmentCheck = await fetchJson(`${url}/api/environment-check`);
  const identity = await fetchJson(`${url}/api/extension/identity`);
  if (identity.body.app !== 'BiReel') die(`unexpected identity at ${url}: ${JSON.stringify(identity.body)}`);
  if (state.mockUpstreams) {
    const problems = await assertMockUpstreams(state, environmentCheck.body);
    if (problems.length > 0) die(`mock upstreams not in place; run cleanup:\n  ${problems.join('\n  ')}`);
  }
  return { url, environmentCheck };
}

export async function launch() {
  const id = runId();
  const p = paths(id);
  if (existsSync(p.state)) {
    const s = JSON.parse(readFileSync(p.state, 'utf8'));
    if (pidAlive(s.serverPid)) die(`run "${id}" already has a live server (pid ${s.serverPid}); pick a new --run id`);
  }
  await buildDistIfNeeded();
  for (const d of [p.data, p.downloads, p.profile, p.evidence]) mkdirSync(d, { recursive: true });
  const settingsFile = path.join(p.data, 'settings.json');
  if (!existsSync(settingsFile))
    writeFileSync(settingsFile, JSON.stringify({ defaultDownloadDir: p.downloads }, null, 2));

  const state = { runId: id, repoRoot, dataDir: p.data, downloadDir: p.downloads, evidenceDir: p.evidence };
  let serverEnv = { ...process.env, BIREEL_DATA_DIR: p.data, PORT: String(opts.port ?? 0), BIREEL_NO_OPEN: '1' };
  if (opts['mock-upstreams']) {
    writeState(id, state);
    serverEnv = await startMockUpstreams(p.scratch, state, serverEnv);
    writeState(id, state);
  }

  const { url, environmentCheck } = await startServerAndVerify(id, p, state, serverEnv);

  const browserOut = openSync(p.browserLog, 'a');
  const exe = findBrowser();
  const browser = spawn(
    exe,
    [
      opts.headed ? '' : '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${p.profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--no-service-autorun',
      '--lang=zh-CN',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      '--window-size=1280,900',
      'about:blank',
    ].filter(Boolean),
    { detached: true, stdio: ['ignore', browserOut, browserOut], windowsHide: true },
  );
  browser.unref();
  state.browserPid = browser.pid;
  state.browserExe = exe;
  writeState(id, state);
  const portFile = path.join(p.profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i += 1) await sleep(200);
  if (!existsSync(portFile)) die(`browser did not expose DevToolsActivePort; see ${p.browserLog}`);
  state.cdpPort = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
  writeState(id, state);

  await withPage(state, async (page) => {
    await page.goto(url);
    await waitFor(page, { role: 'navigation', name: '主导航' }, 15000);
  });
  log(`ready: ${url}`);
  log(
    `environmentCheck.status=${environmentCheck.body.status} ytDlp=${environmentCheck.body.ytDlp.available} ffmpeg=${environmentCheck.body.ffmpeg.available}`,
  );
  log(`data dir:     ${p.data}`);
  log(`download dir: ${p.downloads}`);
  log(`evidence dir: ${p.evidence}`);
  if (state.mockUpstreams) {
    log(`mock upstreams: fake yt-dlp ${state.fakeYtDlp}`);
    log(`mock DeepSeek Base URL: ${state.mockDeepSeekUrl}`);
  }
}

export async function restart() {
  const id = runId();
  const p = paths(id);
  const state = readState(id);
  if (killTree(state.serverPid)) {
    log(`stopped server pid ${state.serverPid}`);
    for (let i = 0; i < 25 && pidAlive(state.serverPid); i += 1) await sleep(200);
  }
  await buildDistIfNeeded();

  let serverEnv = { ...process.env, BIREEL_DATA_DIR: p.data, PORT: String(opts.port ?? 0), BIREEL_NO_OPEN: '1' };
  if (state.mockUpstreams) serverEnv = applyMockUpstreamEnv(p.scratch, serverEnv);

  const { url, environmentCheck } = await startServerAndVerify(id, p, state, serverEnv);
  if (!state.cdpPort || !pidAlive(state.browserPid)) {
    die(`browser pid ${state.browserPid} is not alive; run cleanup and launch a fresh run`);
  }
  await withPage(state, async (page) => {
    await page.goto(url);
    await waitFor(page, { role: 'navigation', name: '主导航' }, 15000);
  });
  log(`restarted: ${url}`);
  log(
    `environmentCheck.status=${environmentCheck.body.status} ytDlp=${environmentCheck.body.ytDlp.available} ffmpeg=${environmentCheck.body.ffmpeg.available}`,
  );
}

export async function doctor() {
  const id = runId();
  const s = readState(id);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  add('server pid alive', pidAlive(s.serverPid), `pid ${s.serverPid}`);
  try {
    const ident = await fetchJson(`${s.url}/api/extension/identity`);
    add('port answers as BiReel', ident.body.app === 'BiReel', `${s.url} -> ${JSON.stringify(ident.body)}`);
    const settings = await fetchJson(`${s.url}/api/settings`);
    add(
      "instance uses this run's download dir",
      path.resolve(settings.body.defaultDownloadDir) === path.resolve(s.downloadDir),
      settings.body.defaultDownloadDir,
    );
    const environmentCheck = await fetchJson(`${s.url}/api/environment-check`);
    add(
      'environment check',
      true,
      `status=${environmentCheck.body.status} ytDlp=${environmentCheck.body.ytDlp.available} ffmpeg=${environmentCheck.body.ffmpeg.available}`,
    );
    if (s.mockUpstreams) {
      const problems = await assertMockUpstreams(s, environmentCheck.body);
      add(
        'mock upstreams in place (fake yt-dlp + mock DeepSeek)',
        problems.length === 0,
        problems.join('; ') || s.mockDeepSeekUrl,
      );
    }
  } catch (err) {
    add('port answers as BiReel', false, `${s.url}: ${err.message}`);
  }
  const serverLogText = existsSync(paths(id).serverLog) ? readFileSync(paths(id).serverLog, 'utf8') : '';
  add("server log names this run's data dir", serverLogText.includes(s.dataDir), s.dataDir);
  const { isBuildStale } = await import(pathToFileURL(path.join(repoRoot, 'scripts/build-staleness.mjs')).href);
  add('dist is fresh vs src', !isBuildStale({ rootDir: repoRoot }), 'stale => relaunch with --rebuild');
  add('browser pid alive', pidAlive(s.browserPid), `pid ${s.browserPid}`);
  try {
    const targets = await fetchJson(`http://127.0.0.1:${s.cdpPort}/json/list`);
    const page =
      targets.body.find((t) => t.id === s.targetId) ??
      targets.body.find((t) => t.type === 'page' && t.url.startsWith(s.url));
    add('browser page on app url', Boolean(page && page.url.startsWith(s.url)), page ? page.url : 'no page target');
  } catch (err) {
    add('browser CDP reachable', false, err.message);
  }
  for (const c of checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name} — ${c.detail}`);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}

export async function cleanup() {
  const id = runId();
  const p = paths(id);
  if (!existsSync(p.state)) {
    log(`no state for run "${id}"; nothing started by this run is tracked`);
  } else {
    const s = JSON.parse(readFileSync(p.state, 'utf8'));
    if (s.cdpPort && pidAlive(s.browserPid)) {
      try {
        const v = await fetchJson(`http://127.0.0.1:${s.cdpPort}/json/version`);
        const ws = new WebSocket(v.body.webSocketDebuggerUrl);
        await new Promise((r) => ws.addEventListener('open', r, { once: true }));
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
        await sleep(1000);
        ws.close();
      } catch {}
    }
    if (killTree(s.browserPid)) log(`stopped browser pid ${s.browserPid}`);
    if (killTree(s.serverPid)) log(`stopped server pid ${s.serverPid}`);
    if (killTree(s.mockDeepSeekPid)) log(`stopped mock DeepSeek pid ${s.mockDeepSeekPid}`);
    mkdirSync(p.evidence, { recursive: true });
    const u = upstreamPaths(p.scratch);
    for (const f of [p.serverLog, p.state, u.ytDlpLog, u.deepSeekLog])
      if (existsSync(f)) writeFileSync(path.join(p.evidence, path.basename(f)), readFileSync(f));
  }
  if (!opts['keep-scratch']) {
    for (let i = 0; i < 10; i += 1) {
      try {
        rmSync(p.scratch, { recursive: true, force: true });
        break;
      } catch {
        await sleep(500);
      }
    }
    log(existsSync(p.scratch) ? `could not fully remove ${p.scratch}` : `removed scratch ${p.scratch}`);
  }
  log(`evidence kept at ${p.evidence}`);
}
