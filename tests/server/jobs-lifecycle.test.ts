import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  Job,
  JobsListResponse,
  SourceVideo,
  SubtitleTrack,
} from '../../src/shared/types.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import { connectSse, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  const videoId = overrides.videoId ?? 'lcVid000001';
  return {
    videoId,
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'Lifecycle Test Video',
    channel: overrides.channel ?? 'BiReel Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: overrides.durationSeconds ?? 180,
    durationText: overrides.durationText ?? '03:00',
    qualities: overrides.qualities ?? [
      {
        height: 1080,
        label: '1080p',
        fps: 60,
        estimatedSizeBytes: 50_000_000,
        estimatedSizeText: '约 47.7 MB',
      },
    ],
    defaultQualityHeight: overrides.defaultQualityHeight ?? 1080,
    subtitleTracks: overrides.subtitleTracks ?? [],
    defaultSubtitleTrackId: overrides.defaultSubtitleTrackId ?? null,
  };
}

function makeEnglishTrack(origin: 'manual' | 'auto' = 'manual'): SubtitleTrack {
  return {
    id: `${origin}:en`,
    languageCode: 'en',
    languageName: '英语 (en)',
    origin,
    isChinese: false,
  };
}

function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  return args[idx + 1]!.replace(/\.%\(ext\)s$/, '');
}

function extractTargetCues(bodyJson: unknown): Array<{ index: number; text: string }> {
  const payload = bodyJson as { messages?: Array<{ role: string; content: string }> };
  const userMsg = payload.messages?.find((m) => m.role === 'user')?.content ?? '';
  const marker = 'TARGET_CUES_JSON:';
  const idx = userMsg.indexOf(marker);
  if (idx === -1) return [];
  return JSON.parse(userMsg.slice(idx + marker.length).trim()) as Array<{
    index: number;
    text: string;
  }>;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('Job lifecycle controls: cancel, retry-download, retry-translation, delete (integration)', () => {
  const harnesses: TestAppHarness[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop()!;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('cancels an actively downloading job, aborts yt-dlp, cleans .part files, broadcasts SSE, advances to the next queued job, and rejects cancelling finished jobs', async () => {
    const jobAStarted = createDeferred<void>();
    let jobASignalAborted = false;

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const url = options.args[options.args.length - 1] ?? '';

          if (url.includes('cancelA0001')) {
            await fs.writeFile(`${outputBase}.f137.mp4.part`, 'partial-video', 'utf8');
            await fs.writeFile(`${outputBase}.f251.webm.part-Frag3`, 'partial-frag', 'utf8');
            await fs.writeFile(`${outputBase}.keep.txt`, 'keep-other-files', 'utf8');
            jobAStarted.resolve();

            await new Promise<void>((resolve) => {
              if (options.signal?.aborted) {
                jobASignalAborted = true;
                resolve();
                return;
              }
              options.signal?.addEventListener(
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
      },
    });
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

      // Cancel queued job C first -> should never be passed to downloadWithYtDlp
      const cancelCRes = await fetch(`${harness.baseUrl}/api/jobs/${jobC.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCRes.status).toBe(200);
      const cancelledC = (await cancelCRes.json()) as Job;
      expect(cancelledC.status).toBe('cancelled');

      // Cancel actively downloading job A -> aborts signal, cleans .part files, advances to B
      const cancelARes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelARes.status).toBe(200);
      const cancelledA = (await cancelARes.json()) as Job;
      expect(cancelledA.status).toBe('cancelled');
      expect(jobASignalAborted).toBe(true);

      // Residual .part files in jobA's VideoFolder must be cleaned up, non-.part file untouched
      const folderAEntries = await fs.readdir(jobA.output.videoFolder);
      expect(folderAEntries.some((name) => name.includes('.part'))).toBe(false);
      expect(folderAEntries).toContain(`${jobA.output.baseFileName}.keep.txt`);

      // Job B should immediately advance and complete
      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
        const foundB = data.jobs.find((j) => j.id === jobB.id);
        return foundB?.status === 'completed';
      });

      // Job C was never downloaded
      expect(
        harness.hostCalls.downloadWithYtDlpCalls.some((call) =>
          call.args.some((arg) => arg.includes('queuedC0003')),
        ),
      ).toBe(false);

      // SSE received cancelled updates for A & C and completed for B
      await waitForCondition(() =>
        sse.events.some(
          (ev) => ev.type === 'job_updated' && ev.job.id === jobA.id && ev.job.status === 'cancelled',
        ),
      );

      // Cancelling an already-cancelled or completed job returns 409
      const cancelAgainRes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelAgainRes.status).toBe(409);

      const cancelCompletedRes = await fetch(`${harness.baseUrl}/api/jobs/${jobB.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCompletedRes.status).toBe(409);

      // Cancelling unknown job returns 404
      const cancelMissingRes = await fetch(`${harness.baseUrl}/api/jobs/non-existent/cancel`, {
        method: 'POST',
      });
      expect(cancelMissingRes.status).toBe(404);

      // Restart preserves cancelled state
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
          // Hold request open until aborted by client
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
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          await fs.writeFile(
            `${outputBase}.en.srt`,
            '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n',
            'utf8',
          );
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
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

    // Submit Job B while Job A is translating -> Job B downloads and queues for translation behind A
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

    // Cancel translating Job A
    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/${jobA.id}/cancel`, {
      method: 'POST',
    });
    expect(cancelRes.status).toBe(200);
    const cancelledA = (await cancelRes.json()) as Job;
    expect(cancelledA.status).toBe('cancelled');

    // Verify in-flight HTTP request was aborted on the server
    await transAAbortedOnServer.promise;

    // Job A must NOT have an .ass file, while sourceSubtitlePath remains intact for future retry-translation
    const assAPath = path.join(jobA.output.videoFolder, `${jobA.output.baseFileName}.ass`);
    await expect(fs.access(assAPath)).rejects.toThrow();

    // Job B must immediately advance in translation queue and complete
    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === jobB.id)?.status === 'completed';
    });
  });

  it('retries download for download_failed and cancelled jobs, overwrites existing output, enforces API key guard, and rejects invalid states', async () => {
    let attemptsForFailVid = 0;
    const cancelRet02Started = createDeferred<void>();

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const url = options.args[options.args.length - 1] ?? '';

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
            if (!options.signal?.aborted && harness.hostCalls.downloadWithYtDlpCalls.filter((c) => c.args.some((a) => a.includes('cancelRet02'))).length === 1) {
              cancelRet02Started.resolve();
              await new Promise<void>((resolve) => {
                options.signal?.addEventListener('abort', () => resolve(), { once: true });
              });
              return { exitCode: 1, stdout: '', stderr: 'aborted' };
            }
            await fs.writeFile(`${outputBase}.mp4`, 'recovered-after-cancel', 'utf8');
            await fs.writeFile(
              `${outputBase}.en.srt`,
              '1\n00:00:01,000 --> 00:00:02,000\nRetry me.\n',
              'utf8',
            );
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          }

          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      // 1. Job fails first download -> download_failed
      const createFailRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'failRetry01', title: 'Retry Download Demo' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const failedJob = (await createFailRes.json()) as Job;

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
        return data.jobs.find((j) => j.id === failedJob.id)?.status === 'download_failed';
      });

      // Retry download -> overwrites stale output and succeeds
      const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${failedJob.id}/retry-download`, {
        method: 'POST',
      });
      expect(retryRes.status).toBe(200);
      const retried = (await retryRes.json()) as Job;
      expect(retried.status).toBe('queued_download');
      expect(retried.errorMessage).toBeNull();

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
        return data.jobs.find((j) => j.id === failedJob.id)?.status === 'completed';
      });

      const videoContent = await fs.readFile(
        path.join(failedJob.output.videoFolder, `${failedJob.output.baseFileName}.mp4`),
        'utf8',
      );
      expect(videoContent).toBe('fresh-recovered-video');
      expect(attemptsForFailVid).toBe(2);

      // Completed job cannot retry-download -> 409
      const retryCompletedRes = await fetch(
        `${harness.baseUrl}/api/jobs/${failedJob.id}/retry-download`,
        { method: 'POST' },
      );
      expect(retryCompletedRes.status).toBe(409);

      // 2. Cancelled non-Chinese job checks API key guard before retry-download
      const stubServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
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
      await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()));
      const stubUrl = `http://127.0.0.1:${(stubServer.address() as AddressInfo).port}`;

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
      const cancelJob = (await createCancelRes.json()) as Job;

      await cancelRet02Started.promise;

      await fetch(`${harness.baseUrl}/api/jobs/${cancelJob.id}/cancel`, { method: 'POST' });

      // Remove API key -> retry-download must be rejected with 400 MISSING_DEEPSEEK_API_KEY
      await fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { apiKey: '' } }),
      });

      const blockedRetryRes = await fetch(
        `${harness.baseUrl}/api/jobs/${cancelJob.id}/retry-download`,
        { method: 'POST' },
      );
      expect(blockedRetryRes.status).toBe(400);
      const blockedErr = (await blockedRetryRes.json()) as { error: string; code?: string };
      expect(blockedErr.code).toBe('MISSING_DEEPSEEK_API_KEY');

      // Restore API key -> retry-download succeeds and completes translation
      await fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { apiKey: 'sk-restored' } }),
      });

      const retryCancelRes = await fetch(
        `${harness.baseUrl}/api/jobs/${cancelJob.id}/retry-download`,
        { method: 'POST' },
      );
      expect(retryCancelRes.status).toBe(200);

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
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

  it('retries translation only without re-downloading video, enforces API key and source subtitle guards, and overwrites existing .ass cleanly', async () => {
    let stubMode: 'fail_402' | 'v1' | 'v2' = 'fail_402';

    const stubServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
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
    await new Promise<void>((resolve) => stubServer.listen(0, '127.0.0.1', () => resolve()));
    const stubUrl = `http://127.0.0.1:${(stubServer.address() as AddressInfo).port}`;

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'video-once', 'utf8');
          await fs.writeFile(
            `${outputBase}.en.srt`,
            '1\n00:00:01,000 --> 00:00:03,000\nKeep the local video.\n',
            'utf8',
          );
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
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
    const job = (await createRes.json()) as Job;

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === job.id)?.status === 'translation_failed';
    });

    expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(1);

    // 1. Missing API key blocks retry-translation with clear Chinese guidance
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: '' } }),
    });
    const noKeyRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(noKeyRes.status).toBe(400);
    const noKeyBody = (await noKeyRes.json()) as { error: string; code?: string };
    expect(noKeyBody.code).toBe('MISSING_DEEPSEEK_API_KEY');
    expect(noKeyBody.error).toContain('设置');

    // 2. Restore API key & stub succeeds -> retry-translation skips download completely
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-trans-retry' } }),
    });
    stubMode = 'v1';

    const retry1Res = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(retry1Res.status).toBe(200);
    const retry1Job = (await retry1Res.json()) as Job;
    expect(retry1Job.status).toBe('queued_translation');

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === job.id)?.status === 'completed';
    });

    // Zero additional downloadWithYtDlp calls!
    expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(1);
    const assPath = path.join(job.output.videoFolder, `${job.output.baseFileName}.ass`);
    const assV1 = await fs.readFile(assPath, 'utf8');
    expect(assV1).toContain('首次恢复译文 1');

    // 3. Re-translate a completed job with existing Source Subtitle -> cleanly overwrites .ass
    stubMode = 'v2';
    const retry2Res = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(retry2Res.status).toBe(200);

    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === job.id)?.status === 'completed';
    });

    expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(1);
    const assV2 = await fs.readFile(assPath, 'utf8');
    expect(assV2).toContain('二次覆盖译文 1');
    expect(assV2).not.toContain('首次恢复译文 1');

    // 4. If Source Subtitle file is removed from disk -> rejected with SOURCE_SUBTITLE_MISSING
    const latestList = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as JobsListResponse;
    const latestJob = latestList.jobs.find((j) => j.id === job.id)!;
    await fs.rm(latestJob.output.sourceSubtitlePath!, { force: true });

    const missingSourceRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-translation`, {
      method: 'POST',
    });
    expect(missingSourceRes.status).toBe(400);
    const missingSourceBody = (await missingSourceRes.json()) as { error: string; code?: string };
    expect(missingSourceBody.code).toBe('SOURCE_SUBTITLE_MISSING');
  });

  it('protects active jobs from deletion, defaults to keeping VideoFolder on disk, optionally deletes VideoFolder safely, and guards against unsafe folder paths', async () => {
    const activeStarted = createDeferred<void>();

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const url = options.args[options.args.length - 1] ?? '';
          if (url.includes('activeDel01')) {
            activeStarted.resolve();
            await new Promise<void>((resolve) => {
              options.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return { exitCode: 1, stdout: '', stderr: 'aborted' };
          }
          await fs.writeFile(`${outputBase}.mp4`, 'video-file-content', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      // 1. Create two completed jobs and one active job
      const keepRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'keepDisk001', title: 'Keep Disk Video' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const keepJob = (await keepRes.json()) as Job;

      const purgeRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'purgeDir002', title: 'Purge Folder Video' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const purgeJob = (await purgeRes.json()) as Job;

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
        return (
          data.jobs.find((j) => j.id === keepJob.id)?.status === 'completed' &&
          data.jobs.find((j) => j.id === purgeJob.id)?.status === 'completed'
        );
      });

      const activeRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'activeDel01', title: 'Active Protected Job' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const activeJob = (await activeRes.json()) as Job;
      await activeStarted.promise;

      // Active job cannot be deleted -> 409
      const deleteActiveRes = await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}`, {
        method: 'DELETE',
      });
      expect(deleteActiveRes.status).toBe(409);
      const activeErr = (await deleteActiveRes.json()) as { error: string; code?: string };
      expect(activeErr.code).toBe('JOB_IS_ACTIVE');
      expect(activeErr.error).toContain('取消');

      // Cancel active job so test cleanup is clean
      await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}/cancel`, { method: 'POST' });

      // 2. Default DELETE (deleteFiles=false) removes record & broadcasts SSE, keeps VideoFolder intact
      const delKeepRes = await fetch(`${harness.baseUrl}/api/jobs/${keepJob.id}`, {
        method: 'DELETE',
      });
      expect(delKeepRes.status).toBe(200);
      const delKeepBody = (await delKeepRes.json()) as {
        ok: true;
        jobId: string;
        deletedFiles: boolean;
      };
      expect(delKeepBody).toEqual({ ok: true, jobId: keepJob.id, deletedFiles: false });

      await expect(
        fs.access(path.join(keepJob.output.videoFolder, `${keepJob.output.baseFileName}.mp4`)),
      ).resolves.toBeUndefined();

      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_deleted' && ev.jobId === keepJob.id),
      );

      // 3. DELETE with ?deleteFiles=true removes record AND VideoFolder safely, leaving sibling folders untouched
      const delPurgeRes = await fetch(
        `${harness.baseUrl}/api/jobs/${purgeJob.id}?deleteFiles=true`,
        { method: 'DELETE' },
      );
      expect(delPurgeRes.status).toBe(200);
      const delPurgeBody = (await delPurgeRes.json()) as {
        ok: true;
        jobId: string;
        deletedFiles: boolean;
      };
      expect(delPurgeBody).toEqual({ ok: true, jobId: purgeJob.id, deletedFiles: true });

      await expect(fs.access(purgeJob.output.videoFolder)).rejects.toThrow();
      // Sibling folder from keepJob is still intact!
      await expect(fs.access(keepJob.output.videoFolder)).resolves.toBeUndefined();

      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_deleted' && ev.jobId === purgeJob.id),
      );

      // 4. Safety guard: corrupted videoFolder pointing to defaultDownloadDir must be refused (400)
      await harness.app.jobStore.update(activeJob.id, (current) => ({
        ...current,
        output: {
          ...current.output,
          videoFolder: harness.defaultDownloadDir,
        },
      }));

      const unsafeDelRes = await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteFiles: true }),
      });
      expect(unsafeDelRes.status).toBe(400);
      const unsafeErr = (await unsafeDelRes.json()) as { error: string; code?: string };
      expect(unsafeErr.code).toBe('UNSAFE_VIDEO_FOLDER_PATH');
      // defaultDownloadDir and keepJob's folder MUST still exist!
      await expect(fs.access(harness.defaultDownloadDir)).resolves.toBeUndefined();
      await expect(fs.access(keepJob.output.videoFolder)).resolves.toBeUndefined();

      // 5. Missing job returns 404
      const delMissingRes = await fetch(`${harness.baseUrl}/api/jobs/does-not-exist`, {
        method: 'DELETE',
      });
      expect(delMissingRes.status).toBe(404);

      // 6. Restart confirms deleted records stay gone
      await harness.restart();
      const jobsAfterRes = await fetch(`${harness.baseUrl}/api/jobs`);
      const jobsAfter = (await jobsAfterRes.json()) as JobsListResponse;
      expect(jobsAfter.jobs.some((j) => j.id === keepJob.id)).toBe(false);
      expect(jobsAfter.jobs.some((j) => j.id === purgeJob.id)).toBe(false);
    } finally {
      sse.close();
    }
  });

  it('on non-Windows platforms refuses to delete a VideoFolder shared with an active job when paths differ only by case', async () => {
    const activeStarted = createDeferred<void>();
    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const url = options.args[options.args.length - 1] ?? '';
          if (url.includes('caseActive1')) {
            activeStarted.resolve();
            await new Promise<void>((resolve) => {
              options.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return { exitCode: 1, stdout: '', stderr: 'aborted' };
          }
          await fs.writeFile(`${outputBase}.mp4`, 'video-file-content', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    const doneRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'caseDone001', title: 'Case Shared Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const doneJob = (await doneRes.json()) as Job;
    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === doneJob.id)?.status === 'completed';
    });

    const activeRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'caseActive1', title: 'Case Active Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const activeJob = (await activeRes.json()) as Job;
    await activeStarted.promise;

    const folder = doneJob.output.videoFolder;
    const caseVariant = path.join(path.dirname(folder), path.basename(folder).toUpperCase());
    await harness.app.jobStore.update(activeJob.id, (current) => ({
      ...current,
      output: { ...current.output, videoFolder: caseVariant },
    }));

    const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    let delRes: Response;
    try {
      delRes = await fetch(`${harness.baseUrl}/api/jobs/${doneJob.id}?deleteFiles=true`, {
        method: 'DELETE',
      });
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
    expect(delRes.status).toBe(409);
    const err = (await delRes.json()) as { code?: string };
    expect(err.code).toBe('VIDEO_FOLDER_IN_USE');
    await expect(fs.access(folder)).resolves.toBeUndefined();

    await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}/cancel`, { method: 'POST' });
  });
});
