import { readJson } from '../helpers/narrow.js';
import { isJob } from '../../src/shared/payloadGuards.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/shared/types.js';
import { createApiClient } from '../../src/client/api.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { connectSse, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { postDownload, makeDownloadSourceVideo as makeSourceVideo } from '../helpers/downloadJobs.js';
import { createDeferred, waitForCondition } from '../helpers/translationJobs.js';

describe('Serial download queue', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('executes multiple downloads strictly serially (concurrency=1), forwards cookies and binary paths, and streams live SSE progress', async () => {
    let activeCount = 0;
    let maxConcurrency = 0;
    const firstGate = createDeferred<void>();
    const firstStarted = createDeferred<void>();
    const secondStarted = createDeferred<void>();

    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        activeCount += 1;
        maxConcurrency = Math.max(maxConcurrency, activeCount);
        try {
          if ((call.url ?? call.inspectionSnapshotPath)?.includes('vid00000001')) {
            firstStarted.resolve();
            await ctx.print('[download]  35.5% of ~100.00MiB at    4.20MiB/s ETA 00:15');
            await firstGate.promise;
            await ctx.print('[download] 100% of  100.00MiB in 00:00:20 at 5.00MiB/s');
            return { files: { [ctx.outputPath('mp4')]: 'fake-mp4-video-1' } };
          }
          secondStarted.resolve();
          await ctx.print('[download]  50.0% of ~10.00MiB at    6.10MiB/s ETA 00:01');
          return { files: { [ctx.outputPath('mp4')]: 'fake-mp4-video-2' } };
        } finally {
          activeCount -= 1;
        }
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'browser', browser: 'firefox' },
        binaries: {
          ytDlpPath: 'C:\\Tools\\yt-dlp.exe',
          ffmpegPath: 'C:\\Tools\\ffmpeg.exe',
        },
      }),
    });

    const api = createApiClient(harness.baseUrl);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const job1 = await readJson(
        await postDownload(harness, {
          video: makeSourceVideo({ videoId: 'vid00000001', title: 'First: Video*' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
        isJob,
      );

      const job2 = await readJson(
        await postDownload(harness, {
          video: makeSourceVideo({ videoId: 'vid00000002', title: 'Second? Video' }),
          qualityHeight: 720,
          subtitleTrack: null,
        }),
        isJob,
      );

      await firstStarted.promise;

      let midJob1: Job | undefined;
      let midJob2: Job | undefined;
      await waitForCondition(async () => {
        const midList = await api.fetchJobs();
        const found1 = midList.jobs.find((j) => j.id === job1.id);
        const found2 = midList.jobs.find((j) => j.id === job2.id);
        if (
          found1?.status === 'downloading' &&
          found1.downloadProgress.percent === 35.5 &&
          found1.downloadProgress.speedText === '4.20MiB/s' &&
          found2 &&
          sse.events.some(
            (ev) =>
              ev.type === 'job_updated' &&
              ev.job.id === job1.id &&
              ev.job.downloadProgress.percent === 35.5 &&
              ev.job.downloadProgress.speedText === '4.20MiB/s',
          )
        ) {
          midJob1 = found1;
          midJob2 = found2;
          return true;
        }
        return false;
      });

      expect(midJob1?.status).toBe('downloading');
      expect(midJob1?.downloadProgress.percent).toBe(35.5);
      expect(midJob1?.downloadProgress.speedText).toBe('4.20MiB/s');
      expect(midJob2?.status).toBe('queued_download');
      expect(fakeYtDlp.calls.filter((call) => call.action === 'download')).toHaveLength(1);

      firstGate.resolve();
      await secondStarted.promise;

      await waitForCondition(async () => {
        const list = await api.fetchJobs();
        return list.jobs.every((j) => j.status === 'completed');
      });

      expect(maxConcurrency).toBe(1);
      expect(fakeYtDlp.calls.filter((call) => call.action === 'download')).toHaveLength(2);

      const [firstCall] = fakeYtDlp.calls.filter((call) => call.action === 'download');
      expect(firstCall?.cookies).toEqual({ kind: 'browser', browser: 'firefox' });
      expect(firstCall?.command).toBe('C:\\Tools\\yt-dlp.exe');
      expect(firstCall?.ffmpegLocation).toBe('C:\\Tools\\ffmpeg.exe');
      expect(firstCall?.mergeOutputFormat).toBe('mp4/mkv');
      expect(firstCall?.argv).toContain('--force-overwrites');
      expect(firstCall?.subtitles).toBeUndefined();

      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_updated' && ev.job.id === job2.id && ev.job.status === 'completed'),
      );
      expect(sse.events.some((ev) => ev.type === 'snapshot')).toBe(true);
      expect(
        sse.events.some(
          (ev) =>
            ev.type === 'job_updated' &&
            ev.job.id === job1.id &&
            ev.job.downloadProgress.percent === 35.5 &&
            ev.job.downloadProgress.speedText === '4.20MiB/s',
        ),
      ).toBe(true);
      expect(
        sse.events.some((ev) => ev.type === 'job_updated' && ev.job.id === job2.id && ev.job.status === 'completed'),
      ).toBe(true);
    } finally {
      firstGate.resolve();
      sse.close();
    }
  });
});
