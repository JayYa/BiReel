import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ApiErrorResponse,
  CookiesTestResponse,
  Job,
  JobsListResponse,
  SourceVideo,
} from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const UPGRADE_COMMAND = 'pip install -U "yt-dlp[default]"';

const PAGE_RELOAD = 'ERROR: [youtube] dQw4w9WgXcQ: The page needs to be reloaded.';
const N_CHALLENGE =
  'WARNING: [youtube] dQw4w9WgXcQ: n challenge solving failed: Some formats may be missing. Ensure you have a supported JavaScript runtime and challenge solver script distribution installed.\nERROR: [youtube] dQw4w9WgXcQ: Requested format is not available.';
const EJS_SKIPPED =
  'WARNING: [youtube] [jsc] Remote components challenge solver script (node) and NPM package (node) were skipped. These may be required to solve JS challenges.\nERROR: [youtube] dQw4w9WgXcQ: Requested format is not available.';

const JS_CHALLENGE_FAILURES = [
  ['the page needs to be reloaded', PAGE_RELOAD],
  ['n challenge solving failed', N_CHALLENGE],
  ['the EJS solver script is missing', EJS_SKIPPED],
] as const;

describe('a failed JS challenge tells the user to install yt-dlp with EJS', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it.each(JS_CHALLENGE_FAILURES)('inspect: %s', async (_name, stderr) => {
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

  it.each(JS_CHALLENGE_FAILURES)('download: %s', async (_name, stderr) => {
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

  it.each(JS_CHALLENGE_FAILURES)('cookie test: %s', async (_name, stderr) => {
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
});

async function createDownloadJob(baseUrl: string): Promise<Job> {
  const videoId = 'dQw4w9WgXcQ';
  const video: SourceVideo = {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: false,
    title: 'JS Challenge Video',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 60,
    durationText: '01:00',
    qualities: [
      {
        height: 720,
        label: '720p',
        fps: 30,
        estimatedSizeBytes: null,
        estimatedSizeText: null,
      },
    ],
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

async function waitForJob(
  baseUrl: string,
  jobId: string,
  predicate: (job: Job) => boolean,
): Promise<Job> {
  return vi.waitFor(async () => {
    const { jobs } = await readJson<JobsListResponse>(await fetch(`${baseUrl}/api/jobs`));
    const job = jobs.find((candidate) => candidate.id === jobId);
    if (!job || !predicate(job)) {
      throw new Error(`Job ${jobId} is still ${job?.status ?? 'missing'}`);
    }
    return job;
  });
}
