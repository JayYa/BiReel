import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiErrorResponse,
  CookiesTestResponse,
  Job,
  JobsListResponse,
  PublicSettings,
  SourceVideo,
} from '../../src/shared/types.js';
import { createHostPlatform } from '../../src/server/hostPlatform.js';
import {
  companionExtensionOrigin,
  LOGIN_COOKIES,
  pushCookies,
  readJson,
} from '../helpers/companionExtension.js';
import type { PushedCookie } from '../../src/server/syncedCookies.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('Synced Cookies pushed by the Companion Extension', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startApp(...args: Parameters<typeof createTestApp>): Promise<TestAppHarness> {
    const harness = await createTestApp(...args);
    harnesses.push(harness);
    return harness;
  }

  it('identifies itself as BiReel to a port probe without exposing anything sensitive', async () => {
    const app = await startApp();

    const res = await fetch(`${app.baseUrl}/api/extension/identity`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ app: 'BiReel', protocol: 1 });
  });

  it('rejects cookie pushes whose Origin is missing or not the Companion Extension', async () => {
    const app = await startApp();
    const origin = await companionExtensionOrigin();

    const missing = await pushCookies(app.baseUrl, LOGIN_COOKIES, null);
    const webPage = await pushCookies(app.baseUrl, LOGIN_COOKIES, 'http://127.0.0.1:5173');
    const otherExtension = await pushCookies(app.baseUrl, LOGIN_COOKIES, `${origin.slice(0, -1)}a`);

    expect([missing.status, webPage.status, otherExtension.status]).toEqual([403, 403, 403]);
    const settings = await readJson<PublicSettings>(await fetch(`${app.baseUrl}/api/settings`));
    expect(settings.syncedCookies).toBeNull();
  });

  it('stores only youtube.com cookies as a Netscape file and reports when and how many were synced, across restarts', async () => {
    const clock = createFakeClock(Date.UTC(2026, 10, 29, 8, 30));
    const app = await startApp({ hostPlatform: createHostPlatform({ platform: 'linux', clock }) });
    const origin = await companionExtensionOrigin();
    const foreign: PushedCookie[] = [
      { domain: '.google.com', path: '/', name: 'NID', value: 'google-secret', secure: true, httpOnly: true },
      { domain: 'notyoutube.com', path: '/', name: 'X', value: 'lookalike', secure: false, httpOnly: false },
    ];

    const res = await pushCookies(app.baseUrl, [...LOGIN_COOKIES, ...foreign], origin);

    expect(res.status).toBe(200);
    const expectedStatus = { syncedAt: '2026-11-29T08:30:00.000Z', cookieCount: 3 };
    expect(await res.json()).toEqual(expectedStatus);
    const stored = await fs.readFile(path.join(app.dataDir, 'synced-cookies.txt'), 'utf8');
    expect(stored.split('\n').map((line) => line.split('\t'))).toEqual([
      ['# Netscape HTTP Cookie File'],
      ['.youtube.com', 'TRUE', '/', 'TRUE', '1893456000', 'SID', 'sid-v1'],
      ['#HttpOnly_.youtube.com', 'TRUE', '/', 'TRUE', '1893456000', 'HSID', 'hsid-v1'],
      ['www.youtube.com', 'FALSE', '/feed', 'FALSE', '0', 'PREF', 'f6=8'],
      [''],
    ]);

    await app.restart();
    const settings = await readJson<PublicSettings>(await fetch(`${app.baseUrl}/api/settings`));
    expect(settings.syncedCookies).toEqual(expectedStatus);
  });

  it('clears the Synced Cookies when the extension pushes an empty set after logout', async () => {
    const app = await startApp();
    const origin = await companionExtensionOrigin();
    await pushCookies(app.baseUrl, LOGIN_COOKIES, origin);

    const res = await pushCookies(app.baseUrl, [], origin);

    expect(res.status).toBe(200);
    const stored = await fs.readFile(path.join(app.dataDir, 'synced-cookies.txt'), 'utf8');
    expect(stored).not.toContain('sid-v1');
    await app.restart();
    const settings = await readJson<PublicSettings>(await fetch(`${app.baseUrl}/api/settings`));
    expect(settings.syncedCookies?.cookieCount).toBe(0);
  });

  it('rejects a malformed push with 400 and keeps the previous Synced Cookies', async () => {
    const app = await startApp();
    const origin = await companionExtensionOrigin();
    await pushCookies(app.baseUrl, LOGIN_COOKIES, origin);

    const notArray = await pushCookies(app.baseUrl, 'SID=1', origin);
    const injected = await pushCookies(
      app.baseUrl,
      [{ ...LOGIN_COOKIES[0], value: 'x\n.evil.com\tTRUE\t/\tFALSE\t0\tA\tB' }],
      origin,
    );

    expect([notArray.status, injected.status]).toEqual([400, 400]);
    const settings = await readJson<PublicSettings>(await fetch(`${app.baseUrl}/api/settings`));
    expect(settings.syncedCookies?.cookieCount).toBe(3);
  });
});

describe.skipIf(process.platform === 'win32')('Synced Cookies on POSIX file systems', () => {
  it('keeps the Synced Cookies file readable by its owner only', async () => {
    const app = await createTestApp();
    try {
      await pushCookies(app.baseUrl, LOGIN_COOKIES, await companionExtensionOrigin());

      const stat = await fs.stat(path.join(app.dataDir, 'synced-cookies.txt'));
      expect(stat.mode & 0o777).toBe(0o600);
    } finally {
      await app.cleanup();
    }
  });
});

describe('extension Cookie Source', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startExtensionModeApp(
    ...args: Parameters<typeof createTestApp>
  ): Promise<TestAppHarness> {
    const app = await createTestApp(...args);
    harnesses.push(app);
    const res = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'extension' } }),
    });
    expect(res.status).toBe(200);
    return app;
  }

  it('persists across restarts even before the first sync', async () => {
    const app = await startExtensionModeApp();

    await app.restart();

    const settings = await readJson<PublicSettings>(await fetch(`${app.baseUrl}/api/settings`));
    expect(settings.cookieSource).toEqual({ mode: 'extension' });
  });

  it('passes the Synced Cookies file to yt-dlp when inspecting and testing cookies', async () => {
    const app = await startExtensionModeApp({
      hostOverrides: {
        async inspectVideo() {
          return JSON.stringify({ id: 'dQw4w9WgXcQ', title: 'Logged-in video' });
        },
      },
    });
    await pushCookies(app.baseUrl, LOGIN_COOKIES, await companionExtensionOrigin());
    const syncedFile = path.join(app.dataDir, 'synced-cookies.txt');

    const inspect = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
    });
    const test = await readJson<CookiesTestResponse>(
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );

    expect(inspect.status).toBe(200);
    expect(app.hostCalls.inspectVideoCalls.at(-1)?.cookieArgs).toEqual(['--cookies', syncedFile]);
    expect(test).toMatchObject({ ok: true, mode: 'extension' });
    expect(app.hostCalls.testCookiesCalls.at(-1)?.cookieArgs).toEqual(['--cookies', syncedFile]);
  });

  it('fails inspect, download, and cookie test with install guidance instead of running without cookies before the first sync', async () => {
    const app = await startExtensionModeApp();

    const inspect = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
    });
    const test = await readJson<CookiesTestResponse>(
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );
    const job = await createDownloadJob(app.baseUrl);
    const failed = await waitForJob(app.baseUrl, job.id, (current) => current.status === 'download_failed');

    expect(inspect.status).toBe(409);
    expect((await readJson<ApiErrorResponse>(inspect)).error).toContain('配套扩展');
    expect(test).toMatchObject({ ok: false, mode: 'extension', errorKind: 'synced_cookies_missing' });
    expect(test.message).toContain('配套扩展');
    expect(test.hint).toContain('立即同步');
    expect(failed.errorMessage).toContain('配套扩展');
    expect(app.hostCalls.inspectVideoCalls).toHaveLength(0);
    expect(app.hostCalls.testCookiesCalls).toHaveLength(0);
    expect(app.hostCalls.downloadWithYtDlpCalls).toHaveLength(0);
  });

  it('downloads a retried Job with the cookies synced since the first attempt', async () => {
    const cookiesSeenByYtDlp: string[] = [];
    const app = await startExtensionModeApp({
      hostOverrides: {
        async downloadWithYtDlp(options) {
          const fileIndex = (options.cookieArgs ?? []).indexOf('--cookies') + 1;
          cookiesSeenByYtDlp.push(await fs.readFile(options.cookieArgs?.[fileIndex] ?? '', 'utf8'));
          return { exitCode: 1, stdout: '', stderr: "ERROR: Sign in to confirm you're not a bot" };
        },
      },
    });
    const origin = await companionExtensionOrigin();
    await pushCookies(app.baseUrl, LOGIN_COOKIES, origin);
    const job = await createDownloadJob(app.baseUrl);
    await waitForJob(app.baseUrl, job.id, (current) => current.status === 'download_failed');

    await pushCookies(app.baseUrl, [{ ...LOGIN_COOKIES[0], value: 'sid-v2' }], origin);
    const retry = await fetch(`${app.baseUrl}/api/jobs/${job.id}/retry-download`, { method: 'POST' });
    expect(retry.status).toBe(200);
    await waitForJob(app.baseUrl, job.id, (current) => current.status === 'download_failed');

    expect(cookiesSeenByYtDlp).toHaveLength(2);
    expect(cookiesSeenByYtDlp[0]).toContain('sid-v1');
    expect(cookiesSeenByYtDlp[1]).toContain('sid-v2');
    expect(cookiesSeenByYtDlp[1]).not.toContain('sid-v1');
  });
});

async function createDownloadJob(baseUrl: string): Promise<Job> {
  const videoId = 'dQw4w9WgXcQ';
  const video: SourceVideo = {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: false,
    title: 'Synced Cookies Video',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 60,
    durationText: '01:00',
    qualities: [{ height: 720, label: '720p', fps: 30, estimatedSizeBytes: null, estimatedSizeText: null }],
    defaultQualityHeight: 720,
    subtitleTracks: [],
    defaultSubtitleTrackId: null,
  };
  const res = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video, qualityHeight: 720, subtitleTrack: null }),
  });
  expect(res.status).toBe(201);
  return readJson<Job>(res);
}

async function waitForJob(baseUrl: string, jobId: string, predicate: (job: Job) => boolean): Promise<Job> {
  return vi.waitFor(async () => {
    const { jobs } = await readJson<JobsListResponse>(await fetch(`${baseUrl}/api/jobs`));
    const job = jobs.find((candidate) => candidate.id === jobId);
    if (!job || !predicate(job)) {
      throw new Error(`Job ${jobId} is still ${job?.status ?? 'missing'}`);
    }
    return job;
  });
}
