import { afterEach, describe, expect, it } from 'vitest';
import type {
  ApiErrorResponse,
  CookiesTestResponse,
} from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const UPGRADE_COMMAND = 'pip install -U "yt-dlp[default]"';

const PAGE_RELOAD = 'ERROR: [youtube] dQw4w9WgXcQ: The page needs to be reloaded.';
const N_CHALLENGE =
  'WARNING: [youtube] dQw4w9WgXcQ: n challenge solving failed: Some formats may be missing. Ensure you have a supported JavaScript runtime and challenge solver script distribution installed.\nERROR: [youtube] dQw4w9WgXcQ: Requested format is not available.';
const EJS_SKIPPED =
  'WARNING: [youtube] [jsc] Remote components challenge solver script (node) and NPM package (node) were skipped. These may be required to solve JS challenges.\nERROR: [youtube] dQw4w9WgXcQ: Requested format is not available.';

const JS_CHALLENGE_FAILURES = [
  ['YouTube asks for a page reload', PAGE_RELOAD],
  ['the n challenge cannot be solved', N_CHALLENGE],
  ['the EJS solver script was skipped', EJS_SKIPPED],
] as const;

const JS_WARNING =
  'WARNING: [youtube] dQw4w9WgXcQ: n challenge solving failed: Some formats may be missing.';
const FFMPEG_MISSING_AFTER_JS_WARNING = `${JS_WARNING}\nERROR: Postprocessing: ffmpeg not found. Please install or provide the path using --ffmpeg-location`;
const NETWORK_FAILURE_AFTER_JS_WARNING = `${JS_WARNING}\nERROR: [youtube] dQw4w9WgXcQ: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>`;
const DEBUG_EJS_VERSION =
  '[debug] Optional libraries: yt-dlp-ejs-0.3.1\nERROR: [youtube] dQw4w9WgXcQ: Unable to download webpage: <urlopen error timed out>';
const PRIVATE_VIDEO_AFTER_JS_WARNING = `${JS_WARNING}\nERROR: [youtube] dQw4w9WgXcQ: Private video. Sign in if you've been granted access to this video`;

describe('a failed JS challenge tells the user to install yt-dlp with EJS', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it.each(JS_CHALLENGE_FAILURES)('inspect tells the user to upgrade yt-dlp when %s', async (_name, stderr) => {
    const app = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          throw Object.assign(new Error('Command failed: yt-dlp'), { stderr });
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      }),
    });

    expect(res.status).toBe(502);
    expect((await readJson<ApiErrorResponse>(res)).error).toContain(UPGRADE_COMMAND);
  });

  it.each(JS_CHALLENGE_FAILURES)('a failed download tells the user to upgrade yt-dlp when %s', async (_name, stderr) => {
    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp() {
          return { exitCode: 1, stdout: '', stderr };
        },
      },
    });
    harnesses.push(app);

    const job = await createDownloadJob(app.baseUrl);
    const failed = await waitForJob(
      app.baseUrl,
      job.id,
      (current) => current.status === 'download_failed',
    );

    expect(failed.errorMessage).toContain(UPGRADE_COMMAND);
  });

  it.each(JS_CHALLENGE_FAILURES)('the cookie test tells the user to upgrade yt-dlp when %s', async (_name, stderr) => {
    const app = await createTestApp({
      hostOverrides: {
        async testCookies() {
          return { ok: false, error: stderr };
        },
      },
    });
    harnesses.push(app);

    const result = await readJson<CookiesTestResponse>(
      await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookieSource: { mode: 'none' } }),
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.errorKind).toBe('js_challenge_unsolved');
    expect(result.hint).toContain(UPGRADE_COMMAND);
  });

  async function failedDownloadMessage(stderr: string): Promise<string | null> {
    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp() {
          return { exitCode: 1, stdout: '', stderr };
        },
      },
    });
    harnesses.push(app);
    const job = await createDownloadJob(app.baseUrl);
    const failed = await waitForJob(
      app.baseUrl,
      job.id,
      (current) => current.status === 'download_failed',
    );
    return failed.errorMessage;
  }

  it('a missing ffmpeg wins over an earlier JS challenge warning', async () => {
    const message = await failedDownloadMessage(FFMPEG_MISSING_AFTER_JS_WARNING);

    expect(message).toContain('ffmpeg');
    expect(message).not.toContain(UPGRADE_COMMAND);
  });

  it('a network failure after a JS challenge warning is not blamed on the JS challenge', async () => {
    const message = await failedDownloadMessage(NETWORK_FAILURE_AFTER_JS_WARNING);

    expect(message).toContain('Unable to download webpage');
    expect(message).not.toContain(UPGRADE_COMMAND);
  });

  it('a [debug] line naming yt-dlp-ejs does not count as a JS challenge failure', async () => {
    const message = await failedDownloadMessage(DEBUG_EJS_VERSION);

    expect(message).not.toContain(UPGRADE_COMMAND);
  });

  it('inspect reports a private video even after a JS challenge warning', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          throw Object.assign(new Error('Command failed: yt-dlp'), {
            stderr: PRIVATE_VIDEO_AFTER_JS_WARNING,
          });
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
    });

    const { error } = await readJson<ApiErrorResponse>(res);
    expect(error).toContain('私享视频');
    expect(error).not.toContain(UPGRADE_COMMAND);
  });
});
