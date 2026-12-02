import fs from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createDeferred, makeSourceVideo, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { createTestApp } from '../helpers/testEnv.js';

describe('Download Stage', () => {
  const { harnesses } = trackLifecycleResources();

  it('cancelling a retried Job still queued behind another download removes its .part files and keeps the rest', async () => {
    const blockerStarted = createDeferred<void>();
    let retriedJobFailedOnce = false;
    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        if (call.url?.includes('blocker0001')) {
          blockerStarted.resolve();
          await ctx.waitForAbort();
          return { exitCode: 1 };
        }
        if (!retriedJobFailedOnce) {
          retriedJobFailedOnce = true;
          return {
            files: {
              [ctx.outputPath('f137.mp4.part')]: 'partial-video',
              [ctx.outputPath('keep.txt')]: 'keep',
            },
            stderr: 'ERROR: network dropped',
            exitCode: 1,
          };
        }
        return { files: { [ctx.outputPath('mp4')]: 'video' } };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const retried = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'retried0001' }));
    await waitForJob(harness.baseUrl, retried.id, (job) => job.status === 'download_failed');
    expect(await fs.readdir(retried.output.videoFolder)).toContain(`${retried.output.baseFileName}.f137.mp4.part`);

    const blocker = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'blocker0001' }));
    await blockerStarted.promise;
    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${retried.id}/retry-download`, { method: 'POST' });
    expect(retryRes.status).toBe(200);

    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${retried.id}/cancel`, { method: 'POST' });
    expect(cancelRes.status).toBe(200);

    expect(await fs.readdir(retried.output.videoFolder)).toEqual([`${retried.output.baseFileName}.keep.txt`]);
    const blockerRunning = await waitForJob(harness.baseUrl, blocker.id, () => true);
    expect(blockerRunning.status).toBe('downloading');
  });

  it('closing the app aborts the running download and leaves the Video Folder untouched', async () => {
    const downloadStarted = createDeferred<void>();
    let aborted = false;
    const fakeYtDlp = createFakeYtDlp({
      async download(_call, ctx) {
        await fs.writeFile(ctx.outputPath('f137.mp4.part'), 'partial-video', 'utf8');
        await fs.writeFile(ctx.outputPath('keep.txt'), 'keep', 'utf8');
        downloadStarted.resolve();
        await ctx.waitForAbort();
        aborted = true;
        return { exitCode: 1 };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const job = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'closing0001' }));
    await downloadStarted.promise;

    await harness.app.stop();

    expect(aborted).toBe(true);
    expect((await fs.readdir(job.output.videoFolder)).sort()).toEqual([
      `${job.output.baseFileName}.f137.mp4.part`,
      `${job.output.baseFileName}.keep.txt`,
    ]);
  });
});
