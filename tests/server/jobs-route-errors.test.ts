import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isApiErrorResponse } from '../../src/shared/payloadGuards.js';
import type { ApiErrorCode } from '../../src/shared/apiErrors.js';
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

function del(harness: TestAppHarness, route: string): Promise<Response> {
  return fetch(`${harness.baseUrl}${route}`, { method: 'DELETE' });
}

interface JobRouteErrorCase {
  name: string;
  status: number;
  code: ApiErrorCode;
  request: () => Promise<Response>;
}

const cases: JobRouteErrorCase[] = [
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
];

describe('Job route errors', () => {
  it.each(cases)('$name responds $status $code', async ({ status, code, request }) => {
    const res = await request();

    expect(res.status).toBe(status);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code });
  });
});
