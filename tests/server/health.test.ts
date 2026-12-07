import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveDeepSeekKey } from '../helpers/deepSeekSettings.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { fetchHealth } from '../helpers/health.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('GET /api/health', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('responds with the Environment Check from saved settings alongside the folder picker', async () => {
    const app = await createTestApp({ hostPlatform: createFakeHostPlatform('darwin') });
    harnesses.push(app);
    await saveDeepSeekKey(app, 'sk-test-key');
    const saved = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ binaries: { ytDlpPath: '/opt/tools/yt-dlp', ffmpegPath: '' } }),
    });
    expect(saved.status).toBe(200);

    const body = await fetchHealth(app);

    expect(body).toMatchObject({
      status: 'ready',
      platform: 'darwin',
      ytDlp: { available: true, resolvedPath: '/opt/tools/yt-dlp', customPath: '/opt/tools/yt-dlp' },
      ffmpeg: { available: true, installCommand: 'brew install ffmpeg' },
      folderPicker: { available: true, tool: 'powershell' },
      deepseek: { configured: true, model: 'deepseek-flash' },
    });
  });

  it('reports the folder picker unavailable when its check rejects', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          throw new Error('spawn which EACCES');
        },
      },
    });
    harnesses.push(app);
    await saveDeepSeekKey(app, 'sk-test-key');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const body = await fetchHealth(app);

    expect(body.status).toBe('ready');
    expect(body.folderPicker).toEqual({ available: false, tool: null });
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*spawn which EACCES/);
  });

  it('queries the latest yt-dlp release again only when asked to refresh', async () => {
    let latest = '2026.08.19';
    const app = await createTestApp({ hostOverrides: { fetchLatestYtDlpRelease: async () => latest } });
    harnesses.push(app);
    await fetchHealth(app);
    latest = '2026.09.01';

    const reused = await fetchHealth(app);
    expect(reused.ytDlp.outdated).toBe(false);
    expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(1);

    const refreshed = await fetchHealth(app, '?refresh=1');
    expect(app.hostCalls.latestYtDlpReleaseFetches).toBe(2);
    expect(refreshed.ytDlp).toMatchObject({ outdated: true, versionBaseline: { version: '2026.09.01' } });
  });
});
