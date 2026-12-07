import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { Job } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { failFsCallFor, holdFsCallFor } from '../helpers/fsFailure.js';
import {
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
} from '../helpers/lifecycleJobs.js';
import { readJson, required } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function downloadFailedJob(harness: TestAppHarness, withEnglishTrack: boolean): Promise<Job> {
  const job = await readJson(
    await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'retryPre001', title: 'Retry Download Preconditions' }),
        qualityHeight: 1080,
        subtitleTrack: withEnglishTrack ? makeEnglishTrack() : null,
      }),
    }),
    isJob,
  );
  let failed: Job | undefined;
  await waitForCondition(async () => {
    const data = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    failed = data.jobs.find((j) => j.id === job.id);
    return failed?.status === 'download_failed';
  });
  return required(failed);
}

async function putSettings(harness: TestAppHarness, body: unknown): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
}

async function jobById(harness: TestAppHarness, id: string): Promise<Job | undefined> {
  const data = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
  return data.jobs.find((j) => j.id === id);
}

const failingYtDlp = () =>
  createFakeYtDlp({
    async download() {
      return { exitCode: 1, stdout: '', stderr: 'ERROR: network timeout' };
    },
  });

describe('retry download preconditions', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses retry download with the same message as a failed download start when the default download directory is inaccessible', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingYtDlp() });
    harnesses.push(harness);
    const failed = await downloadFailedJob(harness, false);
    const downloadDir = path.join(harness.dataDir, 'locked-downloads');
    await fs.mkdir(downloadDir, { recursive: true });
    await putSettings(harness, { defaultDownloadDir: downloadDir });
    failFsCallFor('stat', downloadDir, 'EACCES');

    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/retry-download`, { method: 'POST' });

    expect(retryRes.status).toBe(400);
    expect(await readJson(retryRes, isApiErrorResponse)).toEqual({
      error: `无法访问默认下载路径（${downloadDir}），请前往「设置」页重新选择有效的默认下载目录。`,
      code: 'INVALID_DOWNLOAD_DIR',
    });
    expect(await jobById(harness, failed.id)).toEqual(failed);
  });

  it('refuses retry download of a non-Chinese Subtitle Job once the DeepSeek key is cleared', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingYtDlp() });
    harnesses.push(harness);
    await putSettings(harness, { deepseek: { apiKey: 'sk-cleared-later' } });
    const failed = await downloadFailedJob(harness, true);
    await putSettings(harness, { deepseek: { apiKey: '', clearApiKey: true } });

    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/retry-download`, { method: 'POST' });

    expect(retryRes.status).toBe(400);
    expect(await readJson(retryRes, isApiErrorResponse)).toMatchObject({ code: 'MISSING_DEEPSEEK_API_KEY' });
    expect(await jobById(harness, failed.id)).toEqual(failed);
  });

  it('refuses retry download with 409 JOB_CHANGED when the Job changed while its preconditions were gathered, and keeps the changed Job', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingYtDlp() });
    harnesses.push(harness);
    const downloadDir = path.join(harness.dataDir, 'stale-downloads');
    await fs.mkdir(downloadDir, { recursive: true });
    await putSettings(harness, { defaultDownloadDir: downloadDir });
    const failed = await downloadFailedJob(harness, false);

    const held = holdFsCallFor('stat', downloadDir);
    const staleRetry = fetch(`${harness.baseUrl}/api/jobs/${failed.id}/retry-download`, { method: 'POST' });
    await held.reached;

    const freshRetry = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/retry-download`, { method: 'POST' });
    expect(freshRetry.status).toBe(200);
    let changed: Job | undefined;
    await waitForCondition(async () => {
      changed = await jobById(harness, failed.id);
      return changed?.status === 'download_failed' && changed.revision > failed.revision;
    });

    held.release();
    const staleRes = await staleRetry;

    expect(staleRes.status).toBe(409);
    expect(await readJson(staleRes, isApiErrorResponse)).toEqual({
      error: '任务状态已变化，请刷新后重试',
      code: 'JOB_CHANGED',
    });
    expect(await jobById(harness, failed.id)).toEqual(changed);
  });
});
