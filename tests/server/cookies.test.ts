import { afterEach, describe, expect, it } from 'vitest';
import { isCookiesTestResponse, isPublicSettings } from '../../src/shared/payloadGuards.js';
import type { CookiesTestResponse } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function postCookieTest(app: TestAppHarness, body: unknown): Promise<CookiesTestResponse> {
  const res = await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return await readJson(res, isCookiesTestResponse);
}

describe('CookieSource management API, persistence, testing, and yt-dlp wiring', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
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
    const updated = await readJson(browserRes, isPublicSettings);
    expect(updated.cookieSource).toEqual({ mode: 'browser', browser: 'firefox' });

    await app.restart();
    const afterRestart = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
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
    expect((await readJson(noneRes, isPublicSettings)).cookieSource).toEqual({ mode: 'none' });
  });

  it('runs the cookie test with the draft Cookie Source and yt-dlp path and answers with a discriminated result', async () => {
    const ytDlp = createFakeYtDlp({
      cookieTest: (call) =>
        call.cookies?.kind === 'browser'
          ? { stderr: 'ERROR: database is locked\n', exitCode: 1 }
          : { stdout: 'jNQXAC9IVRw\n' },
    });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const noneTest = await postCookieTest(app, {});
    expect(noneTest).toEqual({
      ok: true,
      mode: 'none',
      message: expect.stringContaining('直接访问 YouTube'),
      latencyMs: expect.any(Number),
    });
    expect(ytDlp.calls.at(-1)).toMatchObject({ action: 'cookieTest', command: 'yt-dlp', cookies: undefined });

    const firefoxTest = await postCookieTest(app, {
      cookieSource: { mode: 'browser', browser: 'firefox' },
      ytDlpPath: String.raw`  D:\Bin\yt-dlp.exe  `,
    });
    expect(firefoxTest).toEqual({
      ok: false,
      mode: 'browser',
      failure: expect.objectContaining({
        kind: 'browser_locked_or_encrypted',
        hint: expect.stringContaining('扩展同步'),
        detail: 'ERROR: database is locked',
      }),
      latencyMs: expect.any(Number),
    });
    expect(ytDlp.calls.at(-1)).toMatchObject({
      command: String.raw`D:\Bin\yt-dlp.exe`,
      cookies: { kind: 'browser', browser: 'firefox' },
    });
    const saved = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
    expect(saved.cookieSource).toEqual({ mode: 'none' });
  });

  it('rejects an invalid draft Cookie Source without running yt-dlp', async () => {
    const ytDlp = createFakeYtDlp();
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'browser', browser: 'chrome' } }),
    });

    expect(res.status).toBe(400);
    expect(ytDlp.calls).toHaveLength(0);
  });
});
