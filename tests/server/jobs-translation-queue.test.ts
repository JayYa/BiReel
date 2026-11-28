import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, SubtitleTrack } from '../../src/shared/types.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';
import { createHostPlatform } from '../../src/server/hostPlatform.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createDeferred, extractOutputBase, extractTargetCues, makeSourceVideo, waitForCondition } from '../helpers/translationJobs.js';

describe('DeepSeek translation queue and retries (integration)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0).reverse()) {
      await harness.cleanup();
    }
    for (const stub of stubs.splice(0).reverse()) {
      await stub.close();
    }
    for (const srv of rawServers.splice(0).reverse()) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('decouples download and translation queues: Video B downloads immediately while Video A is translating, and translation queue stays serial (concurrency=1)', async () => {
    const transAGate = createDeferred<void>();
    const transAStarted = createDeferred<void>();
    let activeTranslations = 0;
    let maxTranslationConcurrency = 0;

    const server = http.createServer((req, res) => {
      activeTranslations += 1;
      maxTranslationConcurrency = Math.max(maxTranslationConcurrency, activeTranslations);
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => void (async () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        const targetCues = extractTargetCues(body);
        const isVideoA = targetCues.some((c) => c.text.includes('VideoA'));

        if (isVideoA) {
          transAStarted.resolve();
          await transAGate.promise;
        }

        activeTranslations -= 1;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    translations: targetCues.map((c) => ({ index: c.index, text: `中:${c.text}` })),
                  }),
                },
              },
            ],
          }),
        );
      })());
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const urlArg = options.args[options.args.length - 1] ?? '';
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          if (urlArg.includes('vidA0000001')) {
            await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nVideoA line\n', 'utf8');
          } else if (urlArg.includes('vidC0000003')) {
            await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nVideoC line\n', 'utf8');
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-decouple', baseUrl: stubUrl },
      }),
    });

    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };

    const jobA = (await (
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'vidA0000001', title: 'Video A' }),
          qualityHeight: 1080,
          subtitleTrack: enTrack,
        }),
      })
    ).json()) as Job;

    try {
      await transAStarted.promise;

      const jobB = (await (
        await fetch(`${harness.baseUrl}/api/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            video: makeSourceVideo({ videoId: 'vidB0000002', title: 'Video B' }),
            qualityHeight: 1080,
            subtitleTrack: null,
          }),
        })
      ).json()) as Job;

      const jobC = (await (
        await fetch(`${harness.baseUrl}/api/jobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            video: makeSourceVideo({ videoId: 'vidC0000003', title: 'Video C' }),
            qualityHeight: 1080,
            subtitleTrack: enTrack,
          }),
        })
      ).json()) as Job;

      await waitForCondition(async () => {
        const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
        const a = list.jobs.find((j) => j.id === jobA.id);
        const b = list.jobs.find((j) => j.id === jobB.id);
        const c = list.jobs.find((j) => j.id === jobC.id);
        return a?.status === 'translating' && b?.status === 'completed' && c?.status === 'queued_translation';
      });

      transAGate.resolve();

      await waitForCondition(async () => {
        const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
        return list.jobs.every((j) => j.status === 'completed');
      });

      expect(maxTranslationConcurrency).toBe(1);
    } finally {
      transAGate.resolve();
    }
  });

  it('retries transient single-batch failure automatically, and on final failure marks translation_failed while preserving video and source/*.srt intact', async () => {
    const clock = createFakeClock();
    let transientCalls = 0;

    const stub = await createDeepSeekStubServer((req) => {
      const targetCues = extractTargetCues(req.bodyJson);
      if (targetCues.some((c) => c.text.includes('FailPermanently'))) {
        return {
          status: 402,
          body: { error: { message: 'Insufficient Balance' } },
        };
      }
      transientCalls += 1;
      if (transientCalls === 1) {
        return {
          status: 429,
          body: { error: { message: 'Too Many Requests' } },
        };
      }
      return {
        status: 200,
        body: {
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  translations: targetCues.map((c) => ({ index: c.index, text: `重试成功：${c.text}` })),
                }),
              },
            },
          ],
        },
      };
    });
    stubs.push(stub);

    const harness = await createTestApp({
      hostPlatform: createHostPlatform({ platform: 'linux', clock }),
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const urlArg = options.args[options.args.length - 1] ?? '';
          await fs.writeFile(`${outputBase}.mp4`, 'precious-video-data', 'utf8');
          if (urlArg.includes('retryOk0001')) {
            await fs.writeFile(
              `${outputBase}.en.srt`,
              '1\n00:00:01,000 --> 00:00:03,000\nTransientRetryLine\n',
              'utf8',
            );
          } else {
            await fs.writeFile(
              `${outputBase}.en.srt`,
              '1\n00:00:01,000 --> 00:00:03,000\nFailPermanently\n',
              'utf8',
            );
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-failure-test', baseUrl: stub.baseUrl },
      }),
    });

    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };

    const retryJob = (await (
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'retryOk0001', title: 'Retry Success' }),
          qualityHeight: 1080,
          subtitleTrack: enTrack,
        }),
      })
    ).json()) as Job;

    const failJob = (await (
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'permFail002', title: 'Balance Failure' }),
          qualityHeight: 1080,
          subtitleTrack: enTrack,
        }),
      })
    ).json()) as Job;

    expect(retryJob.createdAt).toBe('2026-01-01T00:00:00.000Z');
    await clock.waitForTimer(600);
    await clock.advance(600);

    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      const j1 = list.jobs.find((j) => j.id === retryJob.id);
      const j2 = list.jobs.find((j) => j.id === failJob.id);
      return j1?.status === 'completed' && j2?.status === 'translation_failed';
    }, 8000);

    expect(transientCalls).toBe(2);

    const list = ((await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] }).jobs;
    const failedState = list.find((j) => j.id === failJob.id)!;
    expect(failedState.errorMessage).toMatch(/余额不足|402/);
    expect(failedState.output.bilingualSubtitlePath).toBeNull();

    const failFolder = path.join(harness.defaultDownloadDir, 'Balance Failure [permFail002]');
    expect((await fs.readdir(failFolder)).sort()).toEqual(['Balance Failure.mp4', 'source']);
    expect(await fs.readFile(path.join(failFolder, 'Balance Failure.mp4'), 'utf8')).toBe(
      'precious-video-data',
    );
    expect(
      await fs.readFile(path.join(failFolder, 'source', 'Balance Failure.en.srt'), 'utf8'),
    ).toContain('FailPermanently');
  });
});
