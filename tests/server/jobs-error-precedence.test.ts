import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isApiErrorResponse } from '../../src/shared/payloadGuards.js';
import { readJson } from '../helpers/narrow.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  extractOutputBase,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
} from '../helpers/lifecycleJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function breakDownloadDir(harness: TestAppHarness): Promise<void> {
  const invalidFilePath = path.join(harness.dataDir, 'not-a-directory.txt');
  await fs.mkdir(harness.dataDir, { recursive: true });
  await fs.writeFile(invalidFilePath, 'file', 'utf8');
  await putSettings(harness, { defaultDownloadDir: invalidFilePath });
}

async function putSettings(harness: TestAppHarness, body: unknown): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
}

describe('Job lifecycle: error precedence over an invalid download directory', () => {
  const { harnesses } = trackLifecycleResources();

  it('creating a non-Chinese Subtitle Job without a DeepSeek key reports the missing key, not the download directory', async () => {
    const harness = await createTestApp();
    harnesses.push(harness);
    await breakDownloadDir(harness);

    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo(),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });

    expect(res.status).toBe(400);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code: 'MISSING_DEEPSEEK_API_KEY' });
  });

  it('retrying the download of a non-Chinese Subtitle Job without a DeepSeek key reports the missing key, not the download directory', async () => {
    const harness = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        async download() {
          return { exitCode: 1, stdout: '', stderr: 'ERROR: network timeout' };
        },
      }),
    });
    harnesses.push(harness);
    await putSettings(harness, { deepseek: { apiKey: 'sk-cleared-later' } });
    const created = await createDownloadJob(harness.baseUrl, makeSourceVideo(), makeEnglishTrack());
    await waitForJob(harness.baseUrl, created.id, (job) => job.status === 'download_failed');
    await putSettings(harness, { deepseek: { apiKey: '', clearApiKey: true } });
    await breakDownloadDir(harness);

    const res = await fetch(`${harness.baseUrl}/api/jobs/${created.id}/retry-download`, { method: 'POST' });

    expect(res.status).toBe(400);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code: 'MISSING_DEEPSEEK_API_KEY' });
  });

  it('retrying the download of a completed Job reports that retry is not allowed, not the download directory', async () => {
    const harness = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        async download(call) {
          await fs.writeFile(`${extractOutputBase(call.argv)}.mp4`, 'video', 'utf8');
          return { exitCode: 0 };
        },
      }),
    });
    harnesses.push(harness);
    const created = await createDownloadJob(harness.baseUrl);
    await waitForJob(harness.baseUrl, created.id, (job) => job.status === 'completed');
    await breakDownloadDir(harness);

    const res = await fetch(`${harness.baseUrl}/api/jobs/${created.id}/retry-download`, { method: 'POST' });

    expect(res.status).toBe(409);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code: 'JOB_RETRY_DOWNLOAD_NOT_ALLOWED' });
  });
});
