import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { isApiErrorResponse } from '../../src/shared/payloadGuards.js';
import { readJson } from '../helpers/narrow.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { extractOutputBase, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp } from '../helpers/testEnv.js';

describe('Job lifecycle: open Video Folder (integration)', () => {
  const { harnesses } = trackLifecycleResources();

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
    expect(harness.hostCalls.openedFolders).toEqual([folder]);

    await fs.rm(folder, { recursive: true, force: true });

    const goneRes = await fetch(`${harness.baseUrl}/api/jobs/${failed.id}/open-folder`, { method: 'POST' });
    expect(goneRes.status).toBe(404);
    expect(await readJson(goneRes, isApiErrorResponse)).toMatchObject({ code: 'VIDEO_FOLDER_NOT_FOUND' });
    expect(harness.hostCalls.openedFolders).toEqual([folder]);
  });
});
