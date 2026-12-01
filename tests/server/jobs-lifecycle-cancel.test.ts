import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Job, JobsListResponse } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
} from '../helpers/lifecycleJobs.js';
import { connectSse, createTestApp } from '../helpers/testEnv.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { readJson } from '../helpers/companionExtension.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

describe('Job lifecycle: cancel (integration)', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  it('cancels an actively downloading job, aborts yt-dlp, cleans .part files, broadcasts SSE, advances to the next queued job, and rejects cancelling finished jobs', async () => {
    const jobAStarted = createDeferred<void>();
    let jobASignalAborted = false;

    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        const outputBase = extractOutputBase(call.argv);
        const url = call.url ?? '';

        if (url.includes('cancelA0001')) {
          await fs.writeFile(`${outputBase}.f137.mp4.part`, 'partial-video', 'utf8');
          await fs.writeFile(`${outputBase}.f251.webm.part-Frag3`, 'partial-frag', 'utf8');
          await fs.writeFile(`${outputBase}.keep.txt`, 'keep-other-files', 'utf8');
          jobAStarted.resolve();

          await new Promise<void>((resolve) => {
            if (ctx.signal?.aborted) {
              jobASignalAborted = true;
              resolve();
              return;
            }
            ctx.signal?.addEventListener(
              'abort',
              () => {
                jobASignalAborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return { exitCode: 1, stdout: '', stderr: 'Aborted by user' };
        }

        await fs.writeFile(`${outputBase}.mp4`, 'video-b-bytes', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const jobARes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'cancelA0001', title: 'Cancel Download A' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const jobA = (await jobARes.json()) as Job;

      const jobBRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'queuedB0002', title: 'Queued Download B' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const jobB = (await jobBRes.json()) as Job;

      const jobCRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'queuedC0003', title: 'Queued Cancel C' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const jobC = (await jobCRes.json()) as Job;

      await jobAStarted.promise;

      const cancelCRes = await fetch(`${harness.baseUrl}/api/jobs/${jobC.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCRes.status).toBe(200);
      expect(await cancelCRes.json()).toMatchObject({ id: jobC.id, status: 'cancelled' });

      const cancelARes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelARes.status).toBe(200);
      expect(await cancelARes.json()).toMatchObject({ id: jobA.id, status: 'cancelled' });
      expect(jobASignalAborted).toBe(true);

      const folderAEntries = await fs.readdir(jobA.output.videoFolder);
      expect(folderAEntries.some((name) => name.includes('.part'))).toBe(false);
      expect(folderAEntries).toContain(`${jobA.output.baseFileName}.keep.txt`);

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
        const foundB = data.jobs.find((j) => j.id === jobB.id);
        return foundB?.status === 'completed';
      });

      expect(
        fakeYtDlp.calls.some((call) =>
          call.argv.some((arg) => arg.includes('queuedC0003')),
        ),
      ).toBe(false);

      await waitForCondition(() =>
        sse.events.some(
          (ev) => ev.type === 'job_updated' && ev.job.id === jobA.id && ev.job.status === 'cancelled',
        ),
      );

      const cancelCompletedRes = await fetch(`${harness.baseUrl}/api/jobs/${jobB.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCompletedRes.status).toBe(409);
      expect(await cancelCompletedRes.json()).toMatchObject({ code: 'JOB_NOT_CANCELLABLE' });

      const cancelMissingRes = await fetch(`${harness.baseUrl}/api/jobs/non-existent/cancel`, {
        method: 'POST',
      });
      expect(cancelMissingRes.status).toBe(404);

      await harness.restart();
      const afterRestartRes = await fetch(`${harness.baseUrl}/api/jobs`);
      const afterRestart = (await afterRestartRes.json()) as JobsListResponse;
      expect(afterRestart.jobs.find((j) => j.id === jobA.id)?.status).toBe('cancelled');
      expect(afterRestart.jobs.find((j) => j.id === jobC.id)?.status).toBe('cancelled');
      expect(afterRestart.jobs.find((j) => j.id === jobB.id)?.status).toBe('completed');
    } finally {
      sse.close();
    }
  });

  it('cancels an actively translating job, aborts the in-flight DeepSeek HTTP request, does not write .ass, and advances translation queue to the next job', async () => {
    const transAInFlight = createDeferred<void>();
    const transAAbortedOnServer = createDeferred<void>();

    const server = http.createServer((req, res) => {
      let isCancelA = false;
      res.on('close', () => {
        if (isCancelA && !res.writableEnded) {
          transAAbortedOnServer.resolve();
        }
      });

      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userMsg = body.messages?.find((m) => m.role === 'user')?.content ?? '';
        const cues = extractTargetCues(body);

        if (userMsg.includes('Translate Cancel A')) {
          isCancelA = true;
          if (res.closed && !res.writableEnded) {
            transAAbortedOnServer.resolve();
          }
          transAInFlight.resolve();
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    translations: cues.map((c) => ({ index: c.index, text: `中文译文 ${c.index}` })),
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const stubUrl = `http://127.0.0.1:${boundPort(server)}`;

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(
          `${outputBase}.en.srt`,
          '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n',
          'utf8',
        );
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-cancel-trans', baseUrl: stubUrl } }),
    });

    const jobARes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'trCancelA01', title: 'Translate Cancel A' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    const jobA = (await jobARes.json()) as Job;

    await transAInFlight.promise;

    const jobBRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'trNextB0002', title: 'Translate Next B' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    const jobB = (await jobBRes.json()) as Job;

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === jobB.id)?.status === 'queued_translation';
    });

    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
      method: 'POST',
    });
    expect(cancelRes.status).toBe(200);
    const cancelledA = (await cancelRes.json()) as Job;
    expect(cancelledA.status).toBe('cancelled');

    await transAAbortedOnServer.promise;

    const assAPath = path.join(jobA.output.videoFolder, `${jobA.output.baseFileName}.ass`);
    await expect(fs.access(assAPath)).rejects.toThrow();

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === jobB.id)?.status === 'completed';
    });
  });

  it('aborts the translation run that starts after download settle when cancel arrives between settle and hand-off', async () => {
    const clock = createFakeClock();
    const deepSeekRequested = createDeferred<void>();
    const deepSeekAborted = createDeferred<void>();

    const server = http.createServer((req, res) => {
      res.on('close', () => {
        if (!res.writableEnded) {
          deepSeekAborted.resolve();
        }
      });
      req.resume();
      req.on('end', () => deepSeekRequested.resolve());
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const stubUrl = `http://127.0.0.1:${boundPort(server)}`;

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(
          `${outputBase}.en.srt`,
          '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n',
          'utf8',
        );
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({
      fakeYtDlp,
      hostPlatform: createFakeHostPlatform('linux', { clock }),
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-cancel-race', baseUrl: stubUrl } }),
    });

    const settleWritten = createDeferred<void>();
    const releaseSettleWrite = createDeferred<void>();
    let settleWriteGated = false;
    const realWriteFile = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args: unknown[]) => {
      const [target, data] = args;
      if (
        !settleWriteGated &&
        typeof target === 'string' &&
        target.includes('jobs.json') &&
        typeof data === 'string' &&
        data.includes('"queued_translation"')
      ) {
        settleWriteGated = true;
        settleWritten.resolve();
        await releaseSettleWrite.promise;
      }
      return Reflect.apply(realWriteFile, fs, args);
    });

    let videoFolder = '';
    const releaseCleanup = createDeferred<void>();
    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(async (...args: unknown[]) => {
      if (settleWriteGated && args[0] === videoFolder) {
        await releaseCleanup.promise;
      }
      return Reflect.apply(realReaddir, fs, args);
    });

    try {
      const jobRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'raceCancel1', title: 'Cancel Race' }),
          qualityHeight: 1080,
          subtitleTrack: makeEnglishTrack(),
        }),
      });
      const job = await readJson<Job>(jobRes);
      videoFolder = job.output.videoFolder;

      await settleWritten.promise;
      const cancelResPromise = fetch(`${harness.baseUrl}/api/jobs/${job.id}/cancel`, {
        method: 'POST',
      });
      await clock.waitForTimer(2000);
      releaseSettleWrite.resolve();

      await deepSeekRequested.promise;
      releaseCleanup.resolve();

      const cancelRes = await cancelResPromise;
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toMatchObject({ id: job.id, status: 'cancelled' });

      await deepSeekAborted.promise;

      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = await readJson<JobsListResponse>(res);
      expect(data.jobs.find((j) => j.id === job.id)?.status).toBe('cancelled');
      const entries = await fs.readdir(videoFolder);
      expect(entries.some((name) => name.endsWith('.ass'))).toBe(false);
    } finally {
      releaseSettleWrite.resolve();
      releaseCleanup.resolve();
      vi.restoreAllMocks();
    }
  });
});
