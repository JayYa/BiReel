import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CookiesTestResponse, PublicSettings } from '../../src/shared/types.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const SAMPLE_COOKIES_V1 = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tfirst-session-token',
  '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tHSID\tfirst-hsid',
  '',
].join('\n');

const SAMPLE_COOKIES_V2 = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1999999999\tSID\tupdated-session-token',
  '',
].join('\n');

describe('CookieSource management API, persistence, testing, and yt-dlp wiring', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('persists none and browser CookieSource modes across server restarts and rejects unsupported browsers', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    // Switch to browser mode (edge)
    const browserRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'browser', browser: 'edge' },
      }),
    });
    expect(browserRes.status).toBe(200);
    const updated = (await browserRes.json()) as PublicSettings;
    expect(updated.cookieSource).toEqual({ mode: 'browser', browser: 'edge' });

    // Survives restart
    await app.restart();
    const afterRestart = (await (await fetch(`${app.baseUrl}/api/settings`)).json()) as PublicSettings;
    expect(afterRestart.cookieSource).toEqual({ mode: 'browser', browser: 'edge' });

    // Invalid browser is rejected with 400
    const invalidRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'browser', browser: 'unknown-browser' },
      }),
    });
    expect(invalidRes.status).toBe(400);

    // Enabling file mode without an uploaded file is rejected with 400
    const missingFileModeRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'file', fileName: 'cookies.txt', uploadedAt: new Date().toISOString() },
      }),
    });
    expect(missingFileModeRes.status).toBe(400);

    // Switch back to none
    const noneRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'none' } }),
    });
    expect(noneRes.status).toBe(200);
    expect(((await noneRes.json()) as PublicSettings).cookieSource).toEqual({ mode: 'none' });
  });

  it('uploads cookies.txt into isolated dataDir, supports overwrite, survives restart, and clears cleanly', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    // Reject invalid content
    const badRes = await fetch(`${app.baseUrl}/api/settings/cookies/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'broken.txt', content: 'not a valid cookies file' }),
    });
    expect(badRes.status).toBe(400);

    // Upload v1 with path-traversal-like filename (must be sanitized and stored strictly in dataDir)
    const uploadV1 = await fetch(`${app.baseUrl}/api/settings/cookies/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: '..\\..\\youtube_cookies.txt',
        content: SAMPLE_COOKIES_V1,
      }),
    });
    expect(uploadV1.status).toBe(200);
    const v1Settings = (await uploadV1.json()) as PublicSettings;
    expect(v1Settings.cookieSource.mode).toBe('file');
    if (v1Settings.cookieSource.mode === 'file') {
      expect(v1Settings.cookieSource.fileName).toBe('youtube_cookies.txt');
      expect(v1Settings.cookieSource.uploadedAt).toBeTruthy();
    }

    const managedCookiePath = path.join(app.dataDir, 'cookies.txt');
    expect(await fs.readFile(managedCookiePath, 'utf8')).toBe(SAMPLE_COOKIES_V1);

    // Overwrite with v2
    const uploadV2 = await fetch(`${app.baseUrl}/api/settings/cookies/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'fresh-cookies.txt',
        content: SAMPLE_COOKIES_V2,
      }),
    });
    expect(uploadV2.status).toBe(200);
    const v2Settings = (await uploadV2.json()) as PublicSettings;
    expect(v2Settings.cookieSource.mode).toBe('file');
    if (v2Settings.cookieSource.mode === 'file') {
      expect(v2Settings.cookieSource.fileName).toBe('fresh-cookies.txt');
    }
    expect(await fs.readFile(managedCookiePath, 'utf8')).toBe(SAMPLE_COOKIES_V2);

    // Survives server restart
    await app.restart();
    const afterRestart = (await (await fetch(`${app.baseUrl}/api/settings`)).json()) as PublicSettings;
    expect(afterRestart.cookieSource.mode).toBe('file');
    if (afterRestart.cookieSource.mode === 'file') {
      expect(afterRestart.cookieSource.fileName).toBe('fresh-cookies.txt');
    }

    // Clear uploaded cookies.txt via DELETE
    const deleteRes = await fetch(`${app.baseUrl}/api/settings/cookies`, {
      method: 'DELETE',
    });
    expect(deleteRes.status).toBe(200);
    const afterDelete = (await deleteRes.json()) as PublicSettings;
    expect(afterDelete.cookieSource).toEqual({ mode: 'none' });
    await expect(fs.access(managedCookiePath)).rejects.toThrow();

    // Still cleared after restart
    await app.restart();
    const afterDeleteRestart = (await (await fetch(`${app.baseUrl}/api/settings`)).json()) as PublicSettings;
    expect(afterDeleteRestart.cookieSource).toEqual({ mode: 'none' });
  });

  it('tests CookieSource validity via hostAdapter and returns clear Chinese Windows diagnostics on failure', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async testCookies(options) {
          if (options.cookieArgs.includes('chrome')) {
            return {
              ok: false,
              error: 'ERROR: Failed to decrypt with DPAPI. Chrome v127+ uses App-Bound Encryption.',
            };
          }
          if (options.cookieArgs.includes('edge')) {
            return {
              ok: false,
              error: 'ERROR: Could not copy Edge cookie database. [Errno 13] Permission denied',
            };
          }
          return { ok: true };
        },
      },
    });
    harnesses.push(app);

    // 1. Test default none mode -> passes empty cookieArgs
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

    // 2. Test unsaved Chrome browser override -> DPAPI / App-Bound Encryption guidance
    const chromeTest = (await (
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cookieSource: { mode: 'browser', browser: 'chrome' },
          ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
        }),
      })
    ).json()) as CookiesTestResponse;
    expect(chromeTest.ok).toBe(false);
    expect(chromeTest.mode).toBe('browser');
    expect(chromeTest.errorKind).toBe('browser_locked_or_encrypted');
    expect(chromeTest.hint).toContain('cookies.txt');
    expect(app.hostCalls.testCookiesCalls.at(-1)).toMatchObject({
      ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
      cookieArgs: ['--cookies-from-browser', 'chrome'],
    });

    // 3. Test Edge browser lock failure
    const edgeTest = (await (
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cookieSource: { mode: 'browser', browser: 'edge' },
        }),
      })
    ).json()) as CookiesTestResponse;
    expect(edgeTest.ok).toBe(false);
    expect(edgeTest.errorKind).toBe('browser_locked_or_encrypted');
    expect(edgeTest.hint).toContain('cookies.txt');

    // 4. Test file mode before uploading -> returns missing file error without invoking yt-dlp
    const countBeforeMissing = app.hostCalls.testCookiesCalls.length;
    const missingFileTest = (await (
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cookieSource: {
            mode: 'file',
            fileName: 'cookies.txt',
            uploadedAt: '2026-11-26T10:00:00.000Z',
          },
        }),
      })
    ).json()) as CookiesTestResponse;
    expect(missingFileTest.ok).toBe(false);
    expect(missingFileTest.errorKind).toBe('cookies_file_missing');
    expect(app.hostCalls.testCookiesCalls.length).toBe(countBeforeMissing);

    // 5. Upload cookies.txt and test saved file mode -> passes --cookies <managedPath>
    await fetch(`${app.baseUrl}/api/settings/cookies/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'my-yt.txt', content: SAMPLE_COOKIES_V1 }),
    });
    const fileTest = (await (
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as CookiesTestResponse;
    expect(fileTest.ok).toBe(true);
    expect(fileTest.mode).toBe('file');
    expect(fileTest.message).toContain('my-yt.txt');
    expect(app.hostCalls.testCookiesCalls.at(-1)?.cookieArgs).toEqual([
      '--cookies',
      path.join(app.dataDir, 'cookies.txt'),
    ]);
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

    // Mode: none -> empty cookieArgs
    await app.app.hostAdapter.inspectVideo({ url: 'https://www.youtube.com/watch?v=abc123' });
    await app.app.hostAdapter.downloadWithYtDlp({
      args: ['-f', 'best', 'https://www.youtube.com/watch?v=abc123'],
    });
    expect(app.hostCalls.inspectVideoCalls.at(-1)?.cookieArgs).toEqual([]);
    expect(app.hostCalls.downloadWithYtDlpCalls.at(-1)?.cookieArgs).toEqual([]);

    // Mode: browser (firefox) -> ['--cookies-from-browser', 'firefox']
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

    // Mode: file -> ['--cookies', '<dataDir>/cookies.txt']
    await fetch(`${app.baseUrl}/api/settings/cookies/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'cookies.txt', content: SAMPLE_COOKIES_V1 }),
    });
    await app.app.hostAdapter.inspectVideo({ url: 'https://www.youtube.com/watch?v=abc123' });
    await app.app.hostAdapter.downloadWithYtDlp({
      args: ['-f', 'best', 'https://www.youtube.com/watch?v=abc123'],
    });
    const managedCookiePath = path.join(app.dataDir, 'cookies.txt');
    expect(app.hostCalls.inspectVideoCalls.at(-1)?.cookieArgs).toEqual([
      '--cookies',
      managedCookiePath,
    ]);
    expect(app.hostCalls.downloadWithYtDlpCalls.at(-1)?.cookieArgs).toEqual([
      '--cookies',
      managedCookiePath,
    ]);
  });
});
