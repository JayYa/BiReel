import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isApiErrorResponse, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { readJson } from '../helpers/narrow.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { holdFsCallFor } from '../helpers/fsFailure.js';
import { extractOutputBase, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';

describe('Job lifecycle: open Video Folder (integration)', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens the Video Folder of a failed download, and returns 404 VIDEO_FOLDER_NOT_FOUND once the folder is removed', async () => {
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
    const folder = failed.output.videoFolder;

    const openRes = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/open-folder`, { method: 'POST' });
    expect(openRes.status).toBe(200);
    expect(harness.desktopShellCalls.openedFolders).toEqual([folder]);

    await fs.rm(folder, { recursive: true, force: true });

    const goneRes = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/open-folder`, { method: 'POST' });
    expect(goneRes.status).toBe(404);
    expect(await readJson(goneRes, isApiErrorResponse)).toMatchObject({ code: 'VIDEO_FOLDER_NOT_FOUND' });
    expect(harness.desktopShellCalls.openedFolders).toEqual([folder]);
  });

  it('refuses to open the Video Folder with 409 JOB_CHANGED when the Job changed while the folder was checked', async () => {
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

    const held = holdFsCallFor('stat', failed.output.videoFolder);
    const staleOpen = fetch(`${harness.baseUrl}/api/jobs/${failed.id}/open-folder`, { method: 'POST' });
    await held.reached;

    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/retry-download`, { method: 'POST' });
    expect(retryRes.status).toBe(200);
    const changed = await waitForJob(
      harness.baseUrl,
      failed.id,
      (job) => job.status === 'download_failed' && job.revision > failed.revision,
    );

    held.release();
    const staleRes = await staleOpen;

    expect(staleRes.status).toBe(409);
    expect(await readJson(staleRes, isApiErrorResponse)).toEqual({
      error: '任务状态已变化，请刷新后重试',
      code: 'JOB_CHANGED',
    });
    expect(harness.desktopShellCalls.openedFolders).toEqual([]);
    const after = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(after.jobs.find((job) => job.id === failed.id)).toEqual(changed);
  });
});
