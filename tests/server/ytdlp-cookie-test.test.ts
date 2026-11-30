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

  it('hands yt-dlp the draft Cookie Source and yt-dlp path instead of the saved ones', async () => {
    const h = await harness();
    await h.settingsStore.update({ binaries: { ytDlpPath: '/opt/saved/yt-dlp' } });

    const result = await h.ytDlp.testCookies({
      cookieSource: { mode: 'browser', browser: 'firefox' },
      ytDlpPath: String.raw`D:\Bin\yt-dlp.exe`,
    });

    expect(result).toMatchObject({ ok: true, mode: 'browser' });
    expect(h.fake.calls[0]).toMatchObject({
      command: String.raw`D:\Bin\yt-dlp.exe`,
      cookies: { kind: 'browser', browser: 'firefox' },
    });
    expect((await h.settingsStore.getConfig()).cookieSource).toEqual({ mode: 'none' });
  });

  it('passes the Synced Cookies file for a draft extension Cookie Source', async () => {
    const h = await harness();
    await h.syncCookies();

    const result = await h.ytDlp.testCookies({ cookieSource: { mode: 'extension' } });

    expect(result).toMatchObject({ ok: true, mode: 'extension' });
    expect(h.fake.calls[0]?.cookies).toMatchObject({
      kind: 'file',
      path: h.settingsStore.syncedCookies.filePath,
    });
  });

  it('returns, rather than throws, a failure when yt-dlp fails', async () => {
    const h = await harness({
      cookieTest: () => ({ stderr: 'ERROR: database is locked\n', exitCode: 1 }),
    });

    const result = await h.ytDlp.testCookies({ cookieSource: { mode: 'browser', browser: 'firefox' } });

    expect(result).toMatchObject({
      ok: false,
      mode: 'browser',
      failure: { kind: 'browser_locked_or_encrypted' },
    });
    expect(result).not.toHaveProperty('message');
    expect(typeof result.latencyMs).toBe('number');
  });

  it('fails with install and sync guidance and never tests cookies when Synced Cookies were never synced', async () => {
    const h = await harness();

    const result = await h.ytDlp.testCookies({ cookieSource: { mode: 'extension' } });

    expect(result).toMatchObject({
      ok: false,
      mode: 'extension',
      failure: { kind: 'synced_cookies_missing' },
    });
    if (result.ok) throw new Error('expected a failed cookie test');
    expect(result.failure.message).toContain('配套扩展');
    expect(result.failure.hint).toMatch(/配套扩展.*立即同步/);
    expect(h.fake.calls.filter((call) => call.action === 'cookieTest')).toHaveLength(0);
  });

  it('reports a missing yt-dlp before never-synced Synced Cookies', async () => {
    const missing = () => {
      throw Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' });
    };
    const h = await harness({ cookieTest: missing, version: missing });

    const result = await h.ytDlp.testCookies({ cookieSource: { mode: 'extension' } });

    expect(result).toMatchObject({ ok: false, failure: { kind: 'yt_dlp_missing' } });
  });
});
