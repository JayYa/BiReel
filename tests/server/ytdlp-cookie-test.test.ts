import { afterEach, describe, expect, it } from 'vitest';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';

const COOKIE_TEST_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

describe('yt-dlp module testCookies', () => {
  const harnesses: YtDlpModuleHarness[] = [];
  async function harness(...args: Parameters<typeof createYtDlpModuleHarness>) {
    const h = await createYtDlpModuleHarness(...args);
    harnesses.push(h);
    return h;
  }

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('checks the saved Cookie Source and yt-dlp path when no draft is given', async () => {
    const h = await harness();
    await h.useCookieSource({ mode: 'browser', browser: 'firefox' });
    await h.settingsStore.update({ binaries: { ytDlpPath: '/opt/saved/yt-dlp' } });

    const result = await h.ytDlp.testCookies();

    expect(result).toMatchObject({ ok: true, mode: 'browser' });
    expect(result.ok && result.message).toContain('Firefox');
    expect(h.fake.calls).toEqual([
      expect.objectContaining({
        action: 'cookieTest',
        command: '/opt/saved/yt-dlp',
        cookies: { kind: 'browser', browser: 'firefox' },
        jsRuntime: 'node:/usr/local/bin/node',
        url: COOKIE_TEST_URL,
      }),
    ]);
  });
});
