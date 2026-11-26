import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startBiReelServer } from '../../src/server/bootstrap.js';
import { createFakeHostAdapter } from '../helpers/testEnv.js';

describe('BiReel server startup and static hosting', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('serves built frontend static files and opens the default browser on startup', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-start-'));
    const staticDir = path.join(tmpRoot, 'client');
    const dataDir = path.join(tmpRoot, 'appdata');
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body><div id="root">BiReel Static</div></body></html>',
      'utf8',
    );

    const { adapter, calls } = createFakeHostAdapter();

    const started = await startBiReelServer({
      dataDir,
      staticDir,
      hostAdapter: adapter,
      port: 0,
      host: '127.0.0.1',
      openBrowser: true,
    });

    cleanups.push(async () => {
      await started.app.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    expect(calls.openedBrowsers).toEqual([started.url]);

    const htmlRes = await fetch(started.url);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain('BiReel Static');

    const healthRes = await fetch(`${started.url}/api/health`);
    expect(healthRes.status).toBe(200);
  });
});
