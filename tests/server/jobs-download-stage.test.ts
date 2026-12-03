import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { failFsCallFor, holdFsCallFor } from '../helpers/fsFailure.js';
import { createDeferred, makeSourceVideo, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { connectSse, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function setDefaultDownloadDir(harness: TestAppHarness, dir: string): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ defaultDownloadDir: dir }),
  });
  expect(res.status).toBe(200);
}

function blockingFakeYtDlp() {
  const blockerStarted = createDeferred<void>();
  const releaseBlocker = createDeferred<void>();
  const fakeYtDlp = createFakeYtDlp({
    async download(call, ctx) {
      if (call.url?.includes('blocker0001')) {
        blockerStarted.resolve();
        await releaseBlocker.promise;
      }
      return { files: { [ctx.outputPath('mp4')]: 'video' } };
    },
  });
  return { fakeYtDlp, blockerStarted, releaseBlocker };
}

describe('Download Stage', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a queued Job whose default download directory became unusable fails with the directory check message when it starts', async () => {
    const { fakeYtDlp, blockerStarted, releaseBlocker } = blockingFakeYtDlp();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'blocker0001' }));
    await blockerStarted.promise;
    const queued = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'queued00001' }));

    const notADirectory = path.join(harness.dataDir, 'not-a-directory.txt');
    await fs.writeFile(notADirectory, 'file', 'utf8');
    await setDefaultDownloadDir(harness, notADirectory);
    releaseBlocker.resolve();

    const failed = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'download_failed');
    expect(failed.errorMessage).toBe(
      `默认下载路径指向的不是文件夹（${notADirectory}），请前往「设置」页重新选择有效的默认下载目录。`,
    );
    expect(fakeYtDlp.calls.some((call) => call.url?.includes('queued00001'))).toBe(false);
  });

  it('a queued Job whose default download directory became inaccessible fails with the path in the message when it starts', async () => {
    const { fakeYtDlp, blockerStarted, releaseBlocker } = blockingFakeYtDlp();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    const downloadDir = path.join(harness.dataDir, 'locked-downloads');
    await fs.mkdir(downloadDir, { recursive: true });
    await setDefaultDownloadDir(harness, downloadDir);

    await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'blocker0001' }));
    await blockerStarted.promise;
    const queued = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'queued00001' }));

    failFsCallFor('stat', downloadDir, 'EACCES');
    releaseBlocker.resolve();

    const failed = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'download_failed');
    expect(failed.errorMessage).toBe(
      `无法访问默认下载路径（${downloadDir}），请前往「设置」页重新选择有效的默认下载目录。`,
    );
    expect(fakeYtDlp.calls.some((call) => call.url?.includes('queued00001'))).toBe(false);
  });

  it('a queued Job whose missing default download directory cannot be created fails with the path in the message when it starts', async () => {
    const { fakeYtDlp, blockerStarted, releaseBlocker } = blockingFakeYtDlp();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'blocker0001' }));
    await blockerStarted.promise;
    const queued = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'queued00001' }));

    const downloadDir = path.join(harness.dataDir, 'missing-downloads');
    await setDefaultDownloadDir(harness, downloadDir);
    failFsCallFor('mkdir', downloadDir, 'EACCES');
    releaseBlocker.resolve();

    const failed = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'download_failed');
    expect(failed.errorMessage).toBe(
      `无法创建默认下载目录（${downloadDir}），请前往「设置」页重新选择有效的默认下载目录。`,
    );
    expect(fakeYtDlp.calls.some((call) => call.url?.includes('queued00001'))).toBe(false);
  });

  it('a queued Job downloads into the Video Folder under the download directory current when it starts', async () => {
    const { fakeYtDlp, blockerStarted, releaseBlocker } = blockingFakeYtDlp();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'blocker0001' }));
      await blockerStarted.promise;
      const queued = await createDownloadJob(
        harness.baseUrl,
        makeSourceVideo({ videoId: 'moved000001', title: 'Moved Clip' }),
      );

      const newDir = path.join(harness.dataDir, 'new-downloads');
      await fs.mkdir(newDir, { recursive: true });
      await setDefaultDownloadDir(harness, newDir);
      releaseBlocker.resolve();

      const done = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'completed');
      const newFolder = path.join(newDir, 'Moved Clip [moved000001]');
      const firstDownloading = sse.events.find(
        (event) => event.type === 'job_updated' && event.job.id === queued.id && event.job.status === 'downloading',
      );
      expect(firstDownloading?.type === 'job_updated' && firstDownloading.job.output.videoFolder).toBe(newFolder);
      expect(done.output.videoFolder).toBe(newFolder);
      expect(path.dirname(done.output.videoFilePath ?? '')).toBe(newFolder);
      expect(await fs.readFile(done.output.videoFilePath ?? '', 'utf8')).toBe('video');
    } finally {
      sse.close();
    }
  });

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

  it('a Job cancelled while its download start gathers preconditions stays cancelled and never downloads', async () => {
    const { fakeYtDlp, blockerStarted, releaseBlocker } = blockingFakeYtDlp();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    const downloadDir = path.join(harness.dataDir, 'held-downloads');
    await fs.mkdir(downloadDir, { recursive: true });
    await setDefaultDownloadDir(harness, downloadDir);

    await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'blocker0001' }));
    await blockerStarted.promise;
    const queued = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'queued00001' }));

    const held = holdFsCallFor('stat', downloadDir);
    releaseBlocker.resolve();
    await held.reached;

    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${queued.id}/cancel`, { method: 'POST' });
    expect(cancelRes.status).toBe(200);
    held.release();

    const later = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'later000001' }));
    await waitForJob(harness.baseUrl, later.id, (job) => job.status === 'completed');
    const cancelled = await waitForJob(harness.baseUrl, queued.id, () => true);
    expect(cancelled.status).toBe('cancelled');
    expect(fakeYtDlp.calls.some((call) => call.url?.includes('queued00001'))).toBe(false);
  });
});
