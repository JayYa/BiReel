import fs from 'node:fs/promises';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { fetchEnvironmentCheck } from '../helpers/environmentCheck.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { isPublicSettings } from '../../src/shared/payloadGuards.js';

describe('GET /api/environment-check', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('responds with the Environment Check from saved settings', async () => {
    const app = await createTestApp({ hostPlatform: createFakeHostPlatform('darwin') });
    harnesses.push(app);
    await saveDeepSeekKey(app, 'sk-test-key');
    const saved = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ binaries: { ytDlpPath: '/opt/tools/yt-dlp', ffmpegPath: '' } }),
    });
    expect(saved.status).toBe(200);

    const body = await fetchEnvironmentCheck(app);

    expect(body).toMatchObject({
      status: 'ready',
      platform: 'darwin',
      ytDlp: { available: true, resolvedPath: '/opt/tools/yt-dlp', customPath: '/opt/tools/yt-dlp' },
      ffmpeg: { available: true, installCommand: 'brew install ffmpeg' },
      deepseek: { configured: true, model: 'deepseek-flash' },
    });
  });

  it('reports DeepSeek configured with the same conclusion as translationConfigured in settings', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    const readSettings = async () => readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);

    await saveDeepSeekKey(app, 'sk-test-key');
    expect((await readSettings()).translationConfigured).toBe(true);
    expect((await fetchEnvironmentCheck(app)).deepseek.configured).toBe(true);

    await saveDeepSeekKey(app, '');
    expect((await readSettings()).translationConfigured).toBe(false);
    expect((await fetchEnvironmentCheck(app)).deepseek.configured).toBe(false);
  });

  it('queries the latest yt-dlp release again only when asked to refresh', async () => {
    let latest = '2026.08.19';
    const app = await createTestApp({ fetchLatestYtDlpRelease: async () => latest });
    harnesses.push(app);
    await fetchEnvironmentCheck(app);
    latest = '2026.09.01';

    const reused = await fetchEnvironmentCheck(app);
    expect(reused.ytDlp.outdated).toBe(false);
    expect(app.latestYtDlpReleaseFetches).toBe(1);

    const refreshed = await fetchEnvironmentCheck(app, '?refresh=1');
    expect(app.latestYtDlpReleaseFetches).toBe(2);
    expect(refreshed.ytDlp).toMatchObject({ outdated: true, versionBaseline: { version: '2026.09.01' } });
  });

  it('does not leak the host machine home directory into default test app binary lookups', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue('/real-host-home');
    const hostYtDlp = '/real-host-home/.local/bin/yt-dlp';
    const realStat = fs.stat.bind(fs);
    vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
      if (String(args[0]) === hostYtDlp) {
        args[0] = import.meta.filename;
      }
      return Reflect.apply(realStat, fs, args);
    });

    const app = await createTestApp();
    harnesses.push(app);
    const body = await fetchEnvironmentCheck(app);

    expect(body.ytDlp.resolvedPath).toBe('yt-dlp');
  });

  it('routes yt-dlp version probes through fakeYtDlp when provided to createTestApp', async () => {
    const ytDlp = createFakeYtDlp({
      version: () => ({ exitCode: 1, stderr: 'ERROR: broken yt-dlp\n' }),
    });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const body = await fetchEnvironmentCheck(app);

    expect(body.ytDlp).toMatchObject({ available: false, error: 'ERROR: broken yt-dlp' });
    expect(body.ffmpeg).toMatchObject({ available: true, version: '7.1.1' });
    expect(ytDlp.calls).toContainEqual(expect.objectContaining({ action: 'version', command: 'yt-dlp' }));
  });

  it('lets a hostPlatform with custom commands handle binary resolution and probing', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command, args) {
        if (command === 'which' && args[0] === 'yt-dlp') return { stdout: '/custom/bin/yt-dlp\n', stderr: '' };
        if (command === '/custom/bin/yt-dlp' && args[0] === '--version') return { stdout: '2026.07.01\n', stderr: '' };
        if (command === 'which' && args[0] === 'ffmpeg') return { stdout: '/custom/bin/ffmpeg\n', stderr: '' };
        if (command === '/custom/bin/ffmpeg' && args[0] === '-version') {
          return { stdout: 'ffmpeg version 6.1\n', stderr: '' };
        }
        throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      },
    });
    const app = await createTestApp({ hostPlatform: createFakeHostPlatform('linux', { commands }) });
    harnesses.push(app);

    const body = await fetchEnvironmentCheck(app);

    expect(body.ytDlp).toMatchObject({ available: true, version: '2026.07.01', resolvedPath: '/custom/bin/yt-dlp' });
    expect(body.ffmpeg).toMatchObject({ available: true, version: '6.1', resolvedPath: '/custom/bin/ffmpeg' });
  });
});
