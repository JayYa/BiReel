import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { Job } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
  answerPreAnalysis,
} from '../helpers/lifecycleJobs.js';
import { connectSse, createTestApp } from '../helpers/testEnv.js';
import { readJson, required } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';

describe('Job lifecycle: retry-download and retry-translation (integration)', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  it('retries download for download_failed and cancelled jobs and overwrites existing output', async () => {
    let attemptsForFailVid = 0;
    const cancelRet02Started = createDeferred<void>();

    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        const outputBase = extractOutputBase(call.argv);
        const url = call.url ?? '';

        if (url.includes('failRetry01')) {
          attemptsForFailVid += 1;
          if (attemptsForFailVid === 1) {
            await fs.writeFile(`${outputBase}.mp4`, 'stale-corrupt-video', 'utf8');
            return { exitCode: 1, stdout: '', stderr: 'ERROR: network timeout' };
          }
          await fs.writeFile(`${outputBase}.mp4`, 'fresh-recovered-video', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        }

        if (url.includes('cancelRet02')) {
          if (
            !ctx.signal?.aborted &&
            fakeYtDlp.calls.filter((c) => c.argv.some((a) => a.includes('cancelRet02'))).length === 1
          ) {
            cancelRet02Started.resolve();
            await new Promise<void>((resolve) => {
              ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return { exitCode: 1, stdout: '', stderr: 'aborted' };
          }
          await fs.writeFile(`${outputBase}.mp4`, 'recovered-after-cancel', 'utf8');
          await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:02,000\nRetry me.\n', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        }

        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const createFailRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'failRetry01', title: 'Retry Download Demo' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const failedJob = await readJson(createFailRes, isJob);

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = await readJson(res, isJobsListResponse);
        return data.jobs.find((j) => j.id === failedJob.id)?.status === 'download_failed';
      });

      const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${failedJob.id}/retry-download`, {
        method: 'POST',
      });
      expect(retryRes.status).toBe(200);
      const retried = await readJson(retryRes, isJob);
      expect(retried.status).toBe('queued_download');
      expect(retried.errorMessage).toBeNull();

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = await readJson(res, isJobsListResponse);
        return data.jobs.find((j) => j.id === failedJob.id)?.status === 'completed';
      });

      const videoContent = await fs.readFile(
        path.join(failedJob.output.videoFolder, `${failedJob.output.baseFileName}.mp4`),
        'utf8',
      );
      expect(videoContent).toBe('fresh-recovered-video');
      expect(attemptsForFailVid).toBe(2);

      const stubServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          if (answerPreAnalysis(Buffer.concat(chunks).toString('utf8'), res)) return;
          const cues = extractTargetCues(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      translations: cues.map((c) => ({ index: c.index, text: '重试译文' })),
                    }),
                  },
                },
              ],
            }),
          );
        });
      });
      rawServers.push(stubServer);
      await listenOnFetchSafePort(stubServer);
      const stubUrl = `http://127.0.0.1:${boundPort(stubServer)}`;

      await fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { apiKey: 'sk-initial', baseUrl: stubUrl } }),
      });

      const createCancelRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'cancelRet02', title: 'Cancel Then Retry' }),
          qualityHeight: 1080,
          subtitleTrack: makeEnglishTrack(),
        }),
      });
      const cancelJob = await readJson(createCancelRes, isJob);

      await cancelRet02Started.promise;

      await fetch(`${harness.baseUrl}/api/jobs/${cancelJob.id}/cancel`, { method: 'POST' });

      const retryCancelRes = await fetch(`${harness.baseUrl}/api/jobs/${cancelJob.id}/retry-download`, {
        method: 'POST',
      });
      expect(retryCancelRes.status).toBe(200);

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = await readJson(res, isJobsListResponse);
        return data.jobs.find((j) => j.id === cancelJob.id)?.status === 'completed';
      });

      await waitForCondition(() =>
        sse.events.some(
          (ev) => ev.type === 'job_updated' && ev.job.id === cancelJob.id && ev.job.status === 'completed',
        ),
      );
    } finally {
      sse.close();
    }
  });

  it('retries translation only without re-downloading video, enforces the source subtitle guard, and overwrites existing .ass cleanly', async () => {
    let stubMode: 'fail_402' | 'v1' | 'v2' = 'fail_402';

    const stubServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (answerPreAnalysis(Buffer.concat(chunks).toString('utf8'), res)) return;
        if (stubMode === 'fail_402') {
          res.statusCode = 402;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
          return;
        }
        const cues = extractTargetCues(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        const label = stubMode === 'v1' ? '首次恢复译文' : '二次覆盖译文';
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    translations: cues.map((c) => ({ index: c.index, text: `${label} ${c.index}` })),
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    rawServers.push(stubServer);
    await listenOnFetchSafePort(stubServer);
    const stubUrl = `http://127.0.0.1:${boundPort(stubServer)}`;

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-once', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nKeep the local video.\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-trans-retry', baseUrl: stubUrl } }),
    });

    const createRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'retryTr0001', title: 'Retry Translation Only' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    const job = await readJson(createRes, isJob);

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = await readJson(res, isJobsListResponse);
      return data.jobs.find((j) => j.id === job.id)?.status === 'translation_failed';
    });

    expect(fakeYtDlp.calls).toHaveLength(1);

    stubMode = 'v1';

    const retry1Res = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(retry1Res.status).toBe(200);
    const retry1Job = await readJson(retry1Res, isJob);
    expect(retry1Job.status).toBe('queued_translation');

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = await readJson(res, isJobsListResponse);
      return data.jobs.find((j) => j.id === job.id)?.status === 'completed';
    });

    expect(fakeYtDlp.calls).toHaveLength(1);
    const assPath = path.join(job.output.videoFolder, `${job.output.baseFileName}.ass`);
    const assV1 = await fs.readFile(assPath, 'utf8');
    expect(assV1).toContain('首次恢复译文 1');

    stubMode = 'v2';
    const retry2Res = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(retry2Res.status).toBe(200);

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = await readJson(res, isJobsListResponse);
      return data.jobs.find((j) => j.id === job.id)?.status === 'completed';
    });

    expect(fakeYtDlp.calls).toHaveLength(1);
    const assV2 = await fs.readFile(assPath, 'utf8');
    expect(assV2).toContain('二次覆盖译文 1');
    expect(assV2).not.toContain('首次恢复译文 1');

    const latestList = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    const latestJob = required(
      latestList.jobs.find((j) => j.id === job.id),
      `job ${job.id}`,
    );
    await fs.rm(required(latestJob.output.sourceSubtitlePath, 'sourceSubtitlePath'), { force: true });

    const missingSourceRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(missingSourceRes.status).toBe(400);
    const missingSourceBody = await readJson(missingSourceRes, isApiErrorResponse);
    expect(missingSourceBody.code).toBe('SOURCE_SUBTITLE_MISSING');
  });

  it('retries translation for a job cancelled while translating, and the retry completes with a fresh .ass', async () => {
    let holdFirstAttempt = true;
    const firstAttemptInFlight = createDeferred<void>();

    const stubServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (answerPreAnalysis(Buffer.concat(chunks).toString('utf8'), res)) return;
        if (holdFirstAttempt) {
          firstAttemptInFlight.resolve();
          return;
        }
        const cues = extractTargetCues(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    translations: cues.map((c) => ({ index: c.index, text: `取消后重试译文 ${c.index}` })),
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    rawServers.push(stubServer);
    await listenOnFetchSafePort(stubServer);
    const stubUrl = `http://127.0.0.1:${boundPort(stubServer)}`;

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-once', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nRetry after cancel.\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-retry-after-cancel', baseUrl: stubUrl } }),
    });

    const job = await readJson(
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'retryCanTr1', title: 'Retry Translation After Cancel' }),
          qualityHeight: 1080,
          subtitleTrack: makeEnglishTrack(),
        }),
      }),
      isJob,
    );
    await firstAttemptInFlight.promise;

    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/cancel`, { method: 'POST' });
    expect(cancelRes.status).toBe(200);
    expect(await readJson(cancelRes, isJob)).toMatchObject({ status: 'cancelled' });

    holdFirstAttempt = false;
    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, { method: 'POST' });
    expect(retryRes.status).toBe(200);
    expect(await readJson(retryRes, isJob)).toMatchObject({ status: 'queued_translation' });

    await waitForCondition(async () => {
      const data = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      return data.jobs.find((j) => j.id === job.id)?.status === 'completed';
    });

    expect(fakeYtDlp.calls).toHaveLength(1);
    const ass = await fs.readFile(path.join(job.output.videoFolder, `${job.output.baseFileName}.ass`), 'utf8');
    expect(ass).toContain('取消后重试译文 1');
  });
  it('refuses retry translation with MISSING_DEEPSEEK_API_KEY once the key is cleared, and leaves the Job unchanged', async () => {
    const stubServer = http.createServer((_req, res) => {
      res.statusCode = 402;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
    });
    rawServers.push(stubServer);
    await listenOnFetchSafePort(stubServer);

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-once', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nNo key left.\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const putKey = (apiKey: string) =>
      fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deepseek: { apiKey, clearApiKey: !apiKey, baseUrl: `http://127.0.0.1:${boundPort(stubServer)}` },
        }),
      });
    await putKey('sk-cleared-later');

    const job = await readJson(
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'retryNoKey1', title: 'Retry Translation Without Key' }),
          qualityHeight: 1080,
          subtitleTrack: makeEnglishTrack(),
        }),
      }),
      isJob,
    );
    let failed: Job | undefined;
    await waitForCondition(async () => {
      const data = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      failed = data.jobs.find((j) => j.id === job.id);
      return failed?.status === 'translation_failed';
    });

    await putKey('');
    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, { method: 'POST' });

    expect(retryRes.status).toBe(400);
    expect(await readJson(retryRes, isApiErrorResponse)).toMatchObject({ code: 'MISSING_DEEPSEEK_API_KEY' });
    const after = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(after.jobs.find((j) => j.id === job.id)).toEqual(failed);
  });
});
