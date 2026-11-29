import { afterEach, describe, expect, it } from 'vitest';
import type {
  ApiErrorResponse,
  CookiesTestResponse,
} from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const BOT_CHECK =
  "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.";

describe('login and bot-check errors point to extension sync', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('tells a failed download to set up extension sync instead of uploading cookies.txt', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp() {
          return { exitCode: 1, stdout: '', stderr: BOT_CHECK };
        },
      },
    });
    harnesses.push(app);

    const job = await createDownloadJob(app.baseUrl);
    const failed = await waitForJob(app.baseUrl, job.id, (current) => current.status === 'download_failed');

    expect(failed.errorMessage).toContain('扩展同步');
    expect(failed.errorMessage).not.toContain('cookies.txt');
  });

  it('tells a failed inspect to set up extension sync', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          throw new Error(BOT_CHECK);
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
    });

    expect(res.status).toBe(502);
    expect((await readJson<ApiErrorResponse>(res)).error).toContain('扩展同步');
  });

  it('points cookie tests that hit a bot check, anonymously or with Firefox, to extension sync', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async testCookies() {
          return { ok: false, error: BOT_CHECK };
        },
      },
    });
    harnesses.push(app);

    for (const cookieSource of [{ mode: 'none' }, { mode: 'browser', browser: 'firefox' }]) {
      const result = await readJson<CookiesTestResponse>(
        await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cookieSource }),
        }),
      );

      expect(result.errorKind).toBe('cookies_invalid_or_expired');
      expect(result.hint).toContain('扩展同步');
      expect(result.hint).not.toContain('cookies.txt');
    }
  });
});
