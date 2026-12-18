import { postDownload } from '../helpers/downloadJobs.js';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  extractUserMessage,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
  answerPreAnalysis,
} from '../helpers/lifecycleJobs.js';
import { connectSse, createTestApp } from '../helpers/testEnv.js';
import { readJson } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';

describe('Job lifecycle: cancel (integration)', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  it('reports removal when cancelling an inspection and rejects a second cancel as missing', async () => {
    const started = createDeferred<void>();
    const harness = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        async inspect(_, { signal }) {
          const stopped = createDeferred<void>();
          signal.addEventListener('abort', () => stopped.resolve(), { once: true });
          started.resolve();
          await stopped.promise;
          return { exitCode: 1, stderr: 'Aborted' };
        },
      }),
    });
    harnesses.push(harness);
    const { jobs } = harness.app;
    const job = await jobs.createJob({ url: 'https://youtu.be/cancelA0001' });
    await started.promise;
    await expect(jobs.cancelJob(job.id)).resolves.toEqual({ kind: 'removed' });
    await expect(jobs.cancelJob(job.id)).rejects.toMatchObject({ code: 'JOB_NOT_FOUND' });
  });

  it('cancels an actively downloading job, aborts yt-dlp, cleans .part files, broadcasts SSE, advances to the next queued job, and rejects cancelling finished jobs', async () => {
    const jobAStarted = createDeferred<void>();
    let jobASignalAborted = false;

    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        const outputBase = extractOutputBase(call.argv);
        const url = call.url ?? call.inspectionSnapshotPath ?? '';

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
      const jobARes = await postDownload(harness, {
        video: makeSourceVideo({ videoId: 'cancelA0001', title: 'Cancel Download A' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      });
      const jobA = await readJson(jobARes, isJob);

      const jobBRes = await postDownload(harness, {
        video: makeSourceVideo({ videoId: 'queuedB0002', title: 'Queued Download B' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      });
      const jobB = await readJson(jobBRes, isJob);

      const jobCRes = await postDownload(harness, {
        video: makeSourceVideo({ videoId: 'queuedC0003', title: 'Queued Cancel C' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      });
      const jobC = await readJson(jobCRes, isJob);

      await jobAStarted.promise;

      const cancelCRes = await fetch(`${harness.baseUrl}/api/jobs/${jobC.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCRes.status).toBe(200);
      expect(await readJson(cancelCRes, isJob)).toMatchObject({ id: jobC.id, status: 'cancelled' });

      const cancelARes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelARes.status).toBe(200);
      expect(await readJson(cancelARes, isJob)).toMatchObject({ id: jobA.id, status: 'cancelled' });
      expect(jobASignalAborted).toBe(true);

      const folderAEntries = await fs.readdir(jobA.output.videoFolder);
      expect(folderAEntries.some((name) => name.includes('.part'))).toBe(false);
      expect(folderAEntries).toContain(`${jobA.output.baseFileName}.keep.txt`);

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = await readJson(res, isJobsListResponse);
        const foundB = data.jobs.find((j) => j.id === jobB.id);
        return foundB?.status === 'completed';
      });

      expect(
        fakeYtDlp.calls
          .filter((call) => call.action === 'download')
          .some((call) => call.argv.some((arg) => arg.includes('queuedC0003'))),
      ).toBe(false);

      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_updated' && ev.job.id === jobA.id && ev.job.status === 'cancelled'),
      );

      const cancelCompletedRes = await fetch(`${harness.baseUrl}/api/jobs/${jobB.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCompletedRes.status).toBe(409);
      expect(await readJson(cancelCompletedRes, isApiErrorResponse)).toMatchObject({ code: 'JOB_NOT_CANCELLABLE' });

      await harness.restart();
      const afterRestartRes = await fetch(`${harness.baseUrl}/api/jobs`);
      const afterRestart = await readJson(afterRestartRes, isJobsListResponse);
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
        if (answerPreAnalysis(Buffer.concat(chunks).toString('utf8'), res)) return;
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const userMsg = extractUserMessage(body);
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
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n', 'utf8');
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

    const jobARes = await postDownload(harness, {
      video: makeSourceVideo({ videoId: 'trCancelA01', title: 'Translate Cancel A' }),
      qualityHeight: 1080,
      subtitleTrack: makeEnglishTrack(),
    });
    const jobA = await readJson(jobARes, isJob);

    await transAInFlight.promise;

    const jobBRes = await postDownload(harness, {
      video: makeSourceVideo({ videoId: 'trNextB0002', title: 'Translate Next B' }),
      qualityHeight: 1080,
      subtitleTrack: makeEnglishTrack(),
    });
    const jobB = await readJson(jobBRes, isJob);

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = await readJson(res, isJobsListResponse);
      return data.jobs.find((j) => j.id === jobB.id)?.status === 'queued_translation';
    });

    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
      method: 'POST',
    });
    expect(cancelRes.status).toBe(200);
    const cancelledA = await readJson(cancelRes, isJob);
    expect(cancelledA.status).toBe('cancelled');

    await transAAbortedOnServer.promise;

    const assAPath = path.join(jobA.output.videoFolder, `${jobA.output.baseFileName}.ass`);
    await expect(fs.access(assAPath)).rejects.toThrow();

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = await readJson(res, isJobsListResponse);
      return data.jobs.find((j) => j.id === jobB.id)?.status === 'completed';
    });
  });

  it('cancels a job waiting in the translation queue: it stays cancelled and DeepSeek never sees it', async () => {
    const holdA = createDeferred<void>();
    const aInFlight = createDeferred<void>();
    const translatedTitles: string[] = [];

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (answerPreAnalysis(Buffer.concat(chunks).toString('utf8'), res)) return;
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const userMsg = extractUserMessage(body);
        translatedTitles.push(userMsg);
        const reply = () => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      translations: extractTargetCues(body).map((c) => ({
                        index: c.index,
                        text: `中文译文 ${c.index}`,
                      })),
                    }),
                  },
                },
              ],
            }),
          );
        };
        if (userMsg.includes('Queue Hold A')) {
          aInFlight.resolve();
          holdA.promise.then(reply, reply);
          return;
        }
        reply();
      });
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const stubUrl = `http://127.0.0.1:${boundPort(server)}`;

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    try {
      await fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { apiKey: 'sk-cancel-queued', baseUrl: stubUrl } }),
      });

      const postJob = async (videoId: string, title: string) =>
        readJson(
          await postDownload(harness, {
            video: makeSourceVideo({ videoId, title }),
            qualityHeight: 1080,
            subtitleTrack: makeEnglishTrack(),
          }),
          isJob,
        );
      const statusOf = async (jobId: string) => {
        const data = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
        return data.jobs.find((j) => j.id === jobId)?.status;
      };

      const jobA = await postJob('queueHoldA1', 'Queue Hold A');
      await aInFlight.promise;
      const jobB = await postJob('queueCanB01', 'Queue Cancel B');
      await waitForCondition(async () => (await statusOf(jobB.id)) === 'queued_translation');

      const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${jobB.id}/cancel`, { method: 'POST' });
      expect(cancelRes.status).toBe(200);
      expect(await readJson(cancelRes, isJob)).toMatchObject({ id: jobB.id, status: 'cancelled' });

      holdA.resolve();
      await waitForCondition(async () => (await statusOf(jobA.id)) === 'completed');

      expect(await statusOf(jobB.id)).toBe('cancelled');
      expect(translatedTitles.some((msg) => msg.includes('Queue Cancel B'))).toBe(false);
      const entries = await fs.readdir(jobB.output.videoFolder);
      expect(entries.some((name) => name.endsWith('.ass'))).toBe(false);
    } finally {
      holdA.resolve();
    }
  });

  it('rejects cancelling a completed job with 409 without side effects: .part files stay and other jobs keep running', async () => {
    const jobId = 'seeded-completed';
    let seededFolder = '';
    const otherStarted = createDeferred<void>();
    const releaseOther = createDeferred<void>();
    let otherAborted = false;
    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        const outputBase = extractOutputBase(call.argv);
        otherStarted.resolve();
        ctx.signal?.addEventListener('abort', () => {
          otherAborted = true;
        });
        await releaseOther.promise;
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const app = await createTestApp({
      fakeYtDlp,
      jobs: ({ defaultDownloadDir }) => {
        const job = makeSeedJob({ id: jobId, videoId: 'doneCan0001', defaultDownloadDir, status: 'completed' });
        seededFolder = job.output.videoFolder;
        return [job];
      },
    });
    harnesses.push(app);

    await fs.mkdir(seededFolder, { recursive: true });
    const partPath = path.join(seededFolder, 'leftover.f137.mp4.part');
    await fs.writeFile(partPath, 'partial', 'utf8');

    const otherRes = await postDownload(app, {
      video: makeSourceVideo({ videoId: 'otherRun001', title: 'Other Running' }),
      qualityHeight: 1080,
      subtitleTrack: null,
    });
    const other = await readJson(otherRes, isJob);
    await otherStarted.promise;

    try {
      const cancelCompletedRes = await fetch(`${app.baseUrl}/api/jobs/${jobId}/cancel`, {
        method: 'POST',
      });
      expect(cancelCompletedRes.status).toBe(409);
      expect(await readJson(cancelCompletedRes, isApiErrorResponse)).toMatchObject({ code: 'JOB_NOT_CANCELLABLE' });

      const list = await readJson(await fetch(`${app.baseUrl}/api/jobs`), isJobsListResponse);
      expect(list.jobs.find((j) => j.id === jobId)?.status).toBe('completed');
      await expect(fs.access(partPath)).resolves.toBeUndefined();

      releaseOther.resolve();
      await waitForCondition(async () => {
        const res = await fetch(`${app.baseUrl}/api/jobs`);
        const data = await readJson(res, isJobsListResponse);
        return data.jobs.find((j) => j.id === other.id)?.status === 'completed';
      });
      expect(otherAborted).toBe(false);
    } finally {
      releaseOther.resolve();
    }
  });
});
