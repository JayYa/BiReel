import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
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

    expect(body).not.toHaveProperty('folderPicker');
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
    const app = await createTestApp({ hostOverrides: { fetchLatestYtDlpRelease: async () => latest } });
    harnesses.push(app);
    await fetchEnvironmentCheck(app);
    latest = '2026.09.01';

    const reused = await fetchEnvironmentCheck(app);
    expect(reused.ytDlp.outdated).toBe(false);
    expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(1);

    const refreshed = await fetchEnvironmentCheck(app, '?refresh=1');
    expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(2);
    expect(refreshed.ytDlp).toMatchObject({ outdated: true, versionBaseline: { version: '2026.09.01' } });
  });
});
