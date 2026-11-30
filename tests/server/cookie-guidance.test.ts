import { afterEach, describe, expect, it } from 'vitest';
import type { CookiesTestResponse } from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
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

  it('points cookie tests that hit a bot check, anonymously or with Firefox, to extension sync', async () => {
    const app = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ cookieTest: () => ({ stderr: `${BOT_CHECK}\n`, exitCode: 1 }) }),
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

      if (result.ok) throw new Error('cookie test unexpectedly succeeded');
      expect(result.failure.kind).toBe('login_required');
      expect(result.failure.hint).toContain('扩展同步');
      expect(result.failure.hint).not.toContain('cookies.txt');
    }
  });
});
