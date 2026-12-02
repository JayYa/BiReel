import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PublicSettings } from '../../src/shared/types.js';
import { isPublicSettings } from '../../src/shared/payloadGuards.js';
import { readJson } from '../helpers/narrow.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const LEGACY_COOKIES = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tlegacy-session-token',
  '',
].join('\n');

async function seedLegacySettings(
  app: TestAppHarness,
  cookieSource: Record<string, unknown>,
): Promise<void> {
  await fs.mkdir(app.dataDir, { recursive: true });
  await fs.writeFile(
    path.join(app.dataDir, 'settings.json'),
    JSON.stringify({ version: 1, defaultDownloadDir: app.defaultDownloadDir, cookieSource }),
    'utf8',
  );
}

async function getSettings(app: TestAppHarness): Promise<PublicSettings> {
  return readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
}

describe('migrating Cookie Sources BiReel no longer supports', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('turns a saved uploaded-file Cookie Source into none and deletes the old cookies.txt on startup', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    await seedLegacySettings(app, {
      mode: 'file',
      fileName: 'my-cookies.txt',
      uploadedAt: '2026-10-01T08:00:00.000Z',
    });
    const legacyCookiesPath = path.join(app.dataDir, 'cookies.txt');
    await fs.writeFile(legacyCookiesPath, LEGACY_COOKIES, 'utf8');

    await app.restart();

    await expect(fs.access(legacyCookiesPath)).rejects.toThrow();
    expect((await getSettings(app)).cookieSource).toEqual({ mode: 'none' });
    await app.restart();
    expect((await getSettings(app)).cookieSource).toEqual({ mode: 'none' });
  });

  it('turns a saved Chromium browser Cookie Source into none on startup but keeps Firefox', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    await seedLegacySettings(app, { mode: 'browser', browser: 'edge' });

    await app.restart();
    expect((await getSettings(app)).cookieSource).toEqual({ mode: 'none' });

    await seedLegacySettings(app, { mode: 'browser', browser: 'firefox' });
    await app.restart();
    expect((await getSettings(app)).cookieSource).toEqual({ mode: 'browser', browser: 'firefox' });
  });

  it('no longer accepts uploaded cookies.txt or non-Firefox browsers as a Cookie Source', async () => {
    const ytDlp = createFakeYtDlp();
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);
    const putCookieSource = (cookieSource: unknown) =>
      fetch(`${app.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookieSource }),
      });

    const upload = await fetch(`${app.baseUrl}/api/settings/cookies/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'cookies.txt', content: LEGACY_COOKIES }),
    });
    expect(upload.status).toBe(404);
    expect(
      (await putCookieSource({ mode: 'file', fileName: 'cookies.txt', uploadedAt: '' })).status,
    ).toBe(400);
    for (const browser of ['edge', 'chrome', 'brave']) {
      expect((await putCookieSource({ mode: 'browser', browser })).status).toBe(400);
    }
    const testChrome = await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'browser', browser: 'chrome' } }),
    });
    expect(testChrome.status).toBe(400);
    expect(ytDlp.calls).toEqual([]);

    const firefox = await putCookieSource({ mode: 'browser', browser: 'firefox' });
    expect(firefox.status).toBe(200);
    expect((await readJson(firefox, isPublicSettings)).cookieSource).toEqual({
      mode: 'browser',
      browser: 'firefox',
    });
  });

  it('flags a one-time migration notice that stays until the user has seen it', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    expect((await getSettings(app)).cookieMigrationNotice).toBe(false);

    await seedLegacySettings(app, { mode: 'browser', browser: 'chrome' });
    await app.restart();
    expect((await getSettings(app)).cookieMigrationNotice).toBe(true);
    await app.restart();
    expect((await getSettings(app)).cookieMigrationNotice).toBe(true);

    const seen = await fetch(`${app.baseUrl}/api/settings/cookie-migration-notice/seen`, {
      method: 'POST',
    });
    expect(seen.status).toBe(200);
    expect((await readJson(seen, isPublicSettings)).cookieMigrationNotice).toBe(false);
    await app.restart();
    expect((await getSettings(app)).cookieMigrationNotice).toBe(false);
  });

  it('drops the migration notice once the user picks a Cookie Source', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    await seedLegacySettings(app, { mode: 'file', fileName: 'cookies.txt', uploadedAt: '' });
    await app.restart();
    expect((await getSettings(app)).cookieMigrationNotice).toBe(true);

    const res = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'extension' } }),
    });
    expect((await readJson(res, isPublicSettings)).cookieMigrationNotice).toBe(false);
    await app.restart();
    expect((await getSettings(app)).cookieMigrationNotice).toBe(false);
  });
});
