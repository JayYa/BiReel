import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { postDownload } from '../helpers/downloadJobs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { makeSourceVideo } from '../helpers/translationJobs.js';

const harnesses: TestAppHarness[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) {
    await harnesses.pop()?.cleanup();
  }
});

async function setDefaultDownloadDir(harness: TestAppHarness, dir: string): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaultDownloadDir: dir }),
  });
  expect(res.status).toBe(200);
}

function postJob(harness: TestAppHarness): Promise<Response> {
  return postDownload(harness, { video: makeSourceVideo(), qualityHeight: 1080, subtitleTrack: null });
}

describe('creating a Job', () => {
  it('rejects direct download creation and records no Job', async () => {
    const harness = await createTestApp({ fakeYtDlp: createFakeYtDlp() });
    harnesses.push(harness);

    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo(),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });

    expect(res.status).toBe(400);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code: 'INVALID_VIDEO_URL' });
    for (const route of ['/api/inspect', '/api/videos/inspect'])
      expect((await fetch(harness.baseUrl + route, { method: 'POST' })).status).toBe(404);
    const { jobs } = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(jobs).toEqual([]);
  });

  it('rejects the Job with the same message as a failed download start when the default download directory is inaccessible', async () => {
    const harness = await createTestApp({ fakeYtDlp: createFakeYtDlp() });
    harnesses.push(harness);
    const downloadDir = path.join(harness.dataDir, 'locked-downloads');
    await fs.mkdir(downloadDir, { recursive: true });
    await setDefaultDownloadDir(harness, downloadDir);
    failFsCallFor('stat', downloadDir, 'EACCES');

    const res = await postJob(harness);

    expect(res.status).toBe(400);
    expect(await readJson(res, isApiErrorResponse)).toEqual({
      error: `无法访问默认下载路径（${downloadDir}），请前往「设置」页重新选择有效的默认下载目录。`,
      code: 'INVALID_DOWNLOAD_DIR',
    });
    const { jobs } = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(jobs).toMatchObject([{ status: 'inspected' }]);
  });

  it('rejects the Job with the same message as a failed download start when the missing default download directory cannot be created', async () => {
    const harness = await createTestApp({ fakeYtDlp: createFakeYtDlp() });
    harnesses.push(harness);
    const downloadDir = path.join(harness.dataDir, 'missing-downloads');
    await setDefaultDownloadDir(harness, downloadDir);
    failFsCallFor('mkdir', downloadDir, 'EACCES');

    const res = await postJob(harness);

    expect(res.status).toBe(400);
    expect(await readJson(res, isApiErrorResponse)).toEqual({
      error: `无法创建默认下载目录（${downloadDir}），请前往「设置」页重新选择有效的默认下载目录。`,
      code: 'INVALID_DOWNLOAD_DIR',
    });
  });

  it('creates the missing default download directory and accepts the Job', async () => {
    const harness = await createTestApp({ fakeYtDlp: createFakeYtDlp() });
    harnesses.push(harness);
    const downloadDir = path.join(harness.dataDir, 'not-yet', 'downloads');
    await setDefaultDownloadDir(harness, downloadDir);

    const res = await postJob(harness);

    expect(res.status).toBe(200);
    const job = await readJson(res, isJob);
    expect(path.dirname(job.output.videoFolder)).toBe(downloadDir);
    expect((await fs.stat(downloadDir)).isDirectory()).toBe(true);
  });
});
