import fs from 'node:fs/promises';
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderPickerUnavailableError } from '../../src/server/desktopShell/index.js';
import { isApiErrorResponse } from '../../src/shared/payloadGuards.js';
import type { ApiErrorCode } from '../../src/shared/apiErrors.js';
import { companionExtensionOrigin, LOGIN_COOKIES, pushCookies } from '../helpers/companionExtension.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { failFsCallFor, holdFsCallFor } from '../helpers/fsFailure.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { extractOutputBase } from '../helpers/lifecycleJobs.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const harnesses: TestAppHarness[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) {
    await harnesses.pop()?.cleanup();
  }
});

const SEEDED_JOB_ID = 'seeded-completed';

async function appWithCompletedJob(): Promise<TestAppHarness> {
  const harness = await createTestApp({
    jobs: ({ defaultDownloadDir }) => [makeSeedJob({ id: SEEDED_JOB_ID, videoId: 'seededDone1', defaultDownloadDir })],
  });
  harnesses.push(harness);
  return harness;
}

async function appWithFailedDownload(): Promise<{ harness: TestAppHarness; jobId: string; videoFolder: string }> {
  const harness = await createTestApp({
    fakeYtDlp: createFakeYtDlp({
      async download(call) {
        await fs.writeFile(`${extractOutputBase(call.argv)}.f137.mp4.part`, 'partial', 'utf8');
        return { exitCode: 1, stderr: 'ERROR: unable to download video data: HTTP Error 403: Forbidden' };
      },
    }),
  });
  harnesses.push(harness);
  const created = await createDownloadJob(harness.baseUrl);
  const failed = await waitForJob(harness.baseUrl, created.id, (job) => job.status === 'download_failed');
  return { harness, jobId: failed.id, videoFolder: failed.output.videoFolder };
}

function post(harness: TestAppHarness, route: string, body?: unknown): Promise<Response> {
  return fetch(`${harness.baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function put(harness: TestAppHarness, route: string, body: unknown): Promise<Response> {
  return fetch(`${harness.baseUrl}${route}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function getWithHeaders(harness: TestAppHarness, route: string, headers: Record<string, string>): Promise<Response> {
  const target = new URL(route, harness.baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: target.hostname, port: target.port, path: target.pathname, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve(new Response(Buffer.concat(chunks).toString('utf8'), { status: res.statusCode ?? 0 }));
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function plainApp(options: Parameters<typeof createTestApp>[0] = {}): Promise<TestAppHarness> {
  const harness = await createTestApp(options);
  harnesses.push(harness);
  return harness;
}

function del(harness: TestAppHarness, route: string): Promise<Response> {
  return fetch(`${harness.baseUrl}${route}`, { method: 'DELETE' });
}

interface ApiErrorCase {
  name: string;
  status: number;
  code: ApiErrorCode;
  request: () => Promise<Response>;
  body?: Record<string, unknown>;
}

const cases: ApiErrorCase[] = [
  {
    name: 'cancelling a completed Job is a 409 lifecycle rejection',
    status: 409,
    code: 'JOB_NOT_CANCELLABLE',
    async request() {
      const harness = await appWithCompletedJob();
      return post(harness, `/api/jobs/${SEEDED_JOB_ID}/cancel`);
    },
  },
  {
    name: 'retrying the translation of a Job without a Source Subtitle is a 400 lifecycle rejection',
    status: 400,
    code: 'TRANSLATION_NOT_APPLICABLE',
    async request() {
      const harness = await appWithCompletedJob();
      return post(harness, `/api/jobs/${SEEDED_JOB_ID}/retry-translation`);
    },
  },
  {
    name: 'acting on a Job that does not exist',
    status: 404,
    code: 'JOB_NOT_FOUND',
    async request() {
      const harness = await appWithCompletedJob();
      return post(harness, '/api/jobs/does-not-exist/retry-download');
    },
  },
  {
    name: 'opening the Video Folder of a Job that changed meanwhile',
    status: 409,
    code: 'JOB_CHANGED',
    async request() {
      const { harness, jobId, videoFolder } = await appWithFailedDownload();
      const held = holdFsCallFor('stat', videoFolder);
      const staleOpen = post(harness, `/api/jobs/${jobId}/open-folder`);
      await held.reached;
      expect((await post(harness, `/api/jobs/${jobId}/retry-download`)).status).toBe(200);
      held.release();
      return staleOpen;
    },
  },
  {
    name: 'creating a Job without a Source Video',
    status: 400,
    code: 'JOB_VALIDATION_ERROR',
    async request() {
      const harness = await appWithCompletedJob();
      return post(harness, '/api/jobs', {});
    },
  },
  {
    name: 'deleting the files of a Job whose Video Folder was never recorded',
    status: 400,
    code: 'UNSAFE_VIDEO_FOLDER_PATH',
    async request() {
      const harness = await createTestApp({
        jobs: ({ defaultDownloadDir }) => [
          makeSeedJob({ id: SEEDED_JOB_ID, videoId: 'noFolder001', defaultDownloadDir, videoFolder: '' }),
        ],
      });
      harnesses.push(harness);
      return del(harness, `/api/jobs/${SEEDED_JOB_ID}?deleteFiles=true`);
    },
  },
  {
    name: 'deleting the files of a Job when the file system refuses',
    status: 500,
    code: 'DELETE_FILES_FAILED',
    async request() {
      const { harness, jobId, videoFolder } = await appWithFailedDownload();
      failFsCallFor('rm', videoFolder, 'EIO');
      return del(harness, `/api/jobs/${jobId}?deleteFiles=true`);
    },
  },
  {
    name: 'inspecting a video yt-dlp is asked to sign in for',
    status: 502,
    code: 'YT_DLP_FAILURE',
    body: { failure: { kind: 'login_required' } },
    async request() {
      const harness = await plainApp({
        fakeYtDlp: createFakeYtDlp({
          inspect: () => ({
            stderr: "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot.\n",
            exitCode: 1,
          }),
        }),
      });
      return post(harness, '/api/videos/inspect', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    },
  },
  {
    name: 'inspecting a link that is not a YouTube video',
    status: 400,
    code: 'INVALID_VIDEO_URL',
    async request() {
      return post(await plainApp(), '/api/videos/inspect', { url: 'https://vimeo.com/123456789' });
    },
  },
  {
    name: 'saving an empty default download directory',
    status: 400,
    code: 'SETTINGS_SAVE_FAILED',
    async request() {
      return put(await plainApp(), '/api/settings', { defaultDownloadDir: '   ' });
    },
  },
  {
    name: 'testing a Cookie Source BiReel cannot read',
    status: 400,
    code: 'INVALID_COOKIE_SOURCE',
    async request() {
      return post(await plainApp(), '/api/settings/cookies/test', {
        cookieSource: { mode: 'browser', browser: 'chrome' },
      });
    },
  },
  {
    name: 'a malformed push from the Companion Extension',
    status: 400,
    code: 'INVALID_COOKIE_PUSH',
    async request() {
      return pushCookies((await plainApp()).baseUrl, 'SID=1', await companionExtensionOrigin());
    },
  },
  {
    name: 'a cookie push from something other than the Companion Extension',
    status: 403,
    code: 'UNTRUSTED_COOKIE_PUSH_ORIGIN',
    async request() {
      return pushCookies((await plainApp()).baseUrl, LOGIN_COOKIES, 'http://127.0.0.1:5173');
    },
  },
  {
    name: 'opening the folder picker on a host without one',
    status: 503,
    code: 'FOLDER_PICKER_UNAVAILABLE',
    async request() {
      const harness = await plainApp({
        desktopShell: {
          async pickFolder() {
            throw new FolderPickerUnavailableError();
          },
        },
      });
      return post(harness, '/api/settings/pick-folder', {});
    },
  },
  {
    name: 'a request that names BiReel by a non-loopback host',
    status: 403,
    code: 'NON_LOOPBACK_HOST',
    async request() {
      const harness = await plainApp();
      return getWithHeaders(harness, '/api/settings', { Host: `attacker.example:${new URL(harness.baseUrl).port}` });
    },
  },
  {
    name: 'a request from another website',
    status: 403,
    code: 'CROSS_SITE_REQUEST',
    async request() {
      return getWithHeaders(await plainApp(), '/api/settings', { Origin: 'https://attacker.example' });
    },
  },
  {
    name: 'calling an API route that does not exist',
    status: 404,
    code: 'API_ROUTE_NOT_FOUND',
    async request() {
      const harness = await plainApp();
      return fetch(`${harness.baseUrl}/api/does-not-exist`);
    },
  },
  {
    name: 'an unexpected failure keeps its message',
    status: 500,
    code: 'INTERNAL_ERROR',
    body: { error: 'picker crashed' },
    async request() {
      const harness = await plainApp({
        desktopShell: {
          async pickFolder() {
            throw new Error('picker crashed');
          },
        },
      });
      return post(harness, '/api/settings/pick-folder', {});
    },
  },
];

describe('API error responses', () => {
  it.each(cases)('$name responds $status $code', async ({ status, code, body, request }) => {
    const res = await request();

    expect(res.status).toBe(status);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code, ...body });
  });
});
