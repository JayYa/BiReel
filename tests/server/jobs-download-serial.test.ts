import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job } from '../../src/shared/types.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import { connectSse, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { makeDownloadSourceVideo as makeSourceVideo } from '../helpers/downloadJobs.js';
import { createDeferred, extractOutputBase, waitForCondition } from '../helpers/translationJobs.js';

describe('Serial download queue', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('executes multiple downloads strictly serially (concurrency=1), forwards cookies/binary paths/AbortSignal, and streams live SSE progress', async () => {
    let activeCount = 0;
    let maxConcurrency = 0;
    const firstGate = createDeferred<void>();
    const firstStarted = createDeferred<void>();
    const secondStarted = createDeferred<void>();

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          activeCount += 1;
          maxConcurrency = Math.max(maxConcurrency, activeCount);
          try {
            const outputBase = extractOutputBase(options.args);
            const isFirst = options.args.some((arg) => arg.includes('vid00000001'));
            if (isFirst) {
              firstStarted.resolve();
              options.onProgress?.({
                rawLine: '[download]  35.5% of ~100.00MiB at    4.20MiB/s ETA 00:15',
              });
              await firstGate.promise;
              options.onProgress?.({
                percent: 100,
                speedText: '5.00MiB/s',
                totalSizeText: '100.00MiB',
              });
              await fs.writeFile(`${outputBase}.mp4`, 'fake-mp4-video-1', 'utf8');
            } else {
              secondStarted.resolve();
              options.onProgress?.({
                percent: 50,
                speedText: '6.10MiB/s',
              });
              await fs.writeFile(`${outputBase}.mp4`, 'fake-mp4-video-2', 'utf8');
            }
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          } finally {
            activeCount -= 1;
          }
        },
      },
    });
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

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const res1 = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'vid00000001', title: 'First: Video*' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      expect(res1.status).toBe(201);
      const job1 = (await res1.json()) as Job;

      const res2 = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'vid00000002', title: 'Second? Video' }),
          qualityHeight: 720,
          subtitleTrack: null,
        }),
      });
      expect(res2.status).toBe(201);
      const job2 = (await res2.json()) as Job;

      await firstStarted.promise;

      let midJob1!: Job;
      let midJob2!: Job;
      await waitForCondition(async () => {
        const midListRes = await fetch(`${harness.baseUrl}/api/jobs`);
        const midList = (await midListRes.json()) as { jobs: Job[] };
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

      expect(midJob1.status).toBe('downloading');
      expect(midJob1.downloadProgress.percent).toBe(35.5);
      expect(midJob1.downloadProgress.speedText).toBe('4.20MiB/s');
      expect(midJob2.status).toBe('queued_download');
      expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(1);

      firstGate.resolve();
      await secondStarted.promise;

      await waitForCondition(async () => {
        const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
        return list.jobs.every((j) => j.status === 'completed');
      });

      expect(maxConcurrency).toBe(1);
      expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(2);

      const firstCall = harness.hostCalls.downloadWithYtDlpCalls[0]!;
      expect(firstCall.cookieArgs).toEqual(['--cookies-from-browser', 'firefox']);
      expect(firstCall.ytDlpPath).toBe('C:\\Tools\\yt-dlp.exe');
      expect(firstCall.ffmpegPath).toBe('C:\\Tools\\ffmpeg.exe');
      expect(firstCall.signal).toBeInstanceOf(AbortSignal);
      expect(firstCall.args).toContain('--merge-output-format');
      expect(firstCall.args).toContain('mp4/mkv');
      expect(firstCall.args).toContain('--force-overwrites');
      expect(firstCall.args).not.toContain('--write-subs');
      expect(firstCall.args).not.toContain('--write-auto-subs');

      await waitForCondition(() =>
        sse.events.some(
          (ev) => ev.type === 'job_updated' && ev.job.id === job2.id && ev.job.status === 'completed',
        ),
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
        sse.events.some(
          (ev) => ev.type === 'job_updated' && ev.job.id === job2.id && ev.job.status === 'completed',
        ),
      ).toBe(true);
    } finally {
      firstGate.resolve();
      sse.close();
    }
  });
});
