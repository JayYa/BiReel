import { afterEach, describe, expect, it } from 'vitest';
import type { CookiesTestResponse, PublicSettings } from '../../src/shared/types.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('CookieSource management API, persistence, testing, and yt-dlp wiring', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('persists none and Firefox CookieSource modes across server restarts and rejects unsupported browsers', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const browserRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'browser', browser: 'firefox' },
      }),
    });
    expect(browserRes.status).toBe(200);
    const updated = (await browserRes.json()) as PublicSettings;
    expect(updated.cookieSource).toEqual({ mode: 'browser', browser: 'firefox' });

    await app.restart();
    const afterRestart = (await (await fetch(`${app.baseUrl}/api/settings`)).json()) as PublicSettings;
    expect(afterRestart.cookieSource).toEqual({ mode: 'browser', browser: 'firefox' });

    const invalidRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'browser', browser: 'unknown-browser' },
      }),
    });
    expect(invalidRes.status).toBe(400);

    const noneRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'none' } }),
    });
    expect(noneRes.status).toBe(200);
    expect(((await noneRes.json()) as PublicSettings).cookieSource).toEqual({ mode: 'none' });
  });

  it('tests CookieSource validity via hostAdapter and returns clear Chinese diagnostics on failure', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async testCookies(options) {
          if (options.cookieArgs.includes('firefox')) {
            return { ok: false, error: 'ERROR: database is locked' };
          }
          return { ok: true };
        },
      },
    });
    harnesses.push(app);

    const noneTest = (await (
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as CookiesTestResponse;
    expect(noneTest.ok).toBe(true);
    expect(noneTest.mode).toBe('none');
    expect(app.hostCalls.testCookiesCalls.at(-1)?.cookieArgs).toEqual([]);

    const firefoxTest = (await (
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cookieSource: { mode: 'browser', browser: 'firefox' },
          ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
        }),
      })
    ).json()) as CookiesTestResponse;
    expect(firefoxTest.ok).toBe(false);
    expect(firefoxTest.mode).toBe('browser');
    expect(firefoxTest.errorKind).toBe('browser_locked_or_encrypted');
    expect(firefoxTest.hint).toContain('扩展同步');
    expect(app.hostCalls.testCookiesCalls.at(-1)).toMatchObject({
      ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
      cookieArgs: ['--cookies-from-browser', 'firefox'],
    });
  });

  it('automatically attaches active CookieSource args to inspectVideo and downloadWithYtDlp calls', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return JSON.stringify({ id: 'abc123', title: 'Test Video' });
        },
        async downloadWithYtDlp() {
          return { exitCode: 0, stdout: 'done', stderr: '' };
        },
      },
    });
    harnesses.push(app);

    await app.app.hostAdapter.inspectVideo({ url: 'https://www.youtube.com/watch?v=abc123' });
    await app.app.hostAdapter.downloadWithYtDlp({
      args: ['-f', 'best', 'https://www.youtube.com/watch?v=abc123'],
    });
    expect(app.hostCalls.inspectVideoCalls.at(-1)?.cookieArgs).toEqual([]);
    expect(app.hostCalls.downloadWithYtDlpCalls.at(-1)?.cookieArgs).toEqual([]);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'browser', browser: 'firefox' } }),
    });
    await app.app.hostAdapter.inspectVideo({ url: 'https://www.youtube.com/watch?v=abc123' });
    await app.app.hostAdapter.downloadWithYtDlp({
      args: ['-f', 'best', 'https://www.youtube.com/watch?v=abc123'],
    });
    expect(app.hostCalls.inspectVideoCalls.at(-1)?.cookieArgs).toEqual([
      '--cookies-from-browser',
      'firefox',
    ]);
    expect(app.hostCalls.downloadWithYtDlpCalls.at(-1)?.cookieArgs).toEqual([
      '--cookies-from-browser',
      'firefox',
    ]);
  });
});
