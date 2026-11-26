import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, JobSseEvent, SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';

function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  const videoId = overrides.videoId ?? 'trVid000001';
  return {
    videoId,
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'Building Reliable Systems: Part 1?',
    channel: overrides.channel ?? 'Engineering Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: overrides.durationSeconds ?? 180,
    durationText: overrides.durationText ?? '03:00',
    qualities: overrides.qualities ?? [
      { height: 1080, label: '1080p', fps: 60, estimatedSizeBytes: 50_000_000, estimatedSizeText: '约 47.7 MB' },
    ],
    defaultQualityHeight: overrides.defaultQualityHeight ?? 1080,
    subtitleTracks: overrides.subtitleTracks ?? [],
    defaultSubtitleTrackId: overrides.defaultSubtitleTrackId ?? null,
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
  return JSON.parse(userMsg.slice(idx + marker.length).trim()) as Array<{ index: number; text: string }>;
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

function connectSse(url: string): {
  events: JobSseEvent[];
  close: () => void;
  ready: Promise<void>;
} {
  const events: JobSseEvent[] = [];
  let req: http.ClientRequest | null = null;
  let resStream: http.IncomingMessage | null = null;
  const readyDeferred = createDeferred<void>();

  req = http.get(url, (res) => {
    resStream = res;
    res.setEncoding('utf8');
    readyDeferred.resolve();
    let buffer = '';
    res.on('data', (chunk: string) => {
      buffer += chunk;
      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const dataLines = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (dataLines.length > 0) {
          events.push(JSON.parse(dataLines.join('\n')) as JobSseEvent);
        }
      }
    });
  });
  req.on('error', () => {});

  return {
    events,
    ready: readyDeferred.promise,
    close() {
      resStream?.destroy();
      req?.destroy();
    },
  };
}

describe('DeepSeek bilingual subtitle translation pipeline & .ass generation (integration)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
    while (stubs.length > 0) {
      await stubs.pop()!.close();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop()!;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('rejects non-Chinese subtitle job submission when DeepSeek API Key is missing, while allowing Chinese & no-subtitle jobs with zero DeepSeek requests', async () => {
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const urlArg = options.args[options.args.length - 1] ?? '';
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          if (urlArg.includes('zhOnly00001')) {
            await fs.writeFile(
              `${outputBase}.zh-Hans.vtt`,
              'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n中文字幕原文\n',
              'utf8',
            );
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    // Point baseUrl to stub but leave apiKey empty
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { baseUrl: stub.baseUrl } }),
    });

    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };

    // 1. Non-Chinese job MUST be rejected before downloading
    const rejectedRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'blocked0001', title: 'Blocked Video' }),
        qualityHeight: 1080,
        subtitleTrack: enTrack,
      }),
    });
    expect(rejectedRes.status).toBe(400);
    const errBody = (await rejectedRes.json()) as { error: string; code?: string };
    expect(errBody.code).toBe('MISSING_DEEPSEEK_API_KEY');
    expect(errBody.error).toContain('DeepSeek API Key');
    expect(errBody.error).toContain('设置');
    expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(0);

    // 2. Chinese subtitle job MUST succeed without API key and trigger zero DeepSeek calls
    const zhRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'zhOnly00001', title: 'Chinese Only Video' }),
        qualityHeight: 1080,
        subtitleTrack: {
          id: 'manual:zh-Hans',
          languageCode: 'zh-Hans',
          languageName: '简体中文 (zh-Hans)',
          origin: 'manual',
          isChinese: true,
        },
      }),
    });
    expect(zhRes.status).toBe(201);
    const zhJob = (await zhRes.json()) as Job;

    // 3. No-subtitle job MUST succeed without API key and trigger zero DeepSeek calls
    const noSubRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'noSub000002', title: 'No Subtitle Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(noSubRes.status).toBe(201);
    const noSubJob = (await noSubRes.json()) as Job;

    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      return (
        list.jobs.find((j) => j.id === zhJob.id)?.status === 'completed' &&
        list.jobs.find((j) => j.id === noSubJob.id)?.status === 'completed'
      );
    });

    expect(stub.requests).toHaveLength(0);
  });

  it('translates auto-origin subtitle end-to-end with deepseek-flash + thinking disabled, streams SSE translation progress, writes matching .ass ONLY at root, and keeps source/*.srt intact', async () => {
    const stub = await createDeepSeekStubServer((req) => {
      const targetCues = extractTargetCues(req.bodyJson);
      return {
        status: 200,
        body: {
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  translations: targetCues.map((c) => ({
                    index: c.index,
                    text: `译文[${c.index}]：${c.text}`,
                  })),
                }),
              },
            },
          ],
        },
      };
    });
    stubs.push(stub);

    const rollingVtt = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:01.500',
      'Hello everyone welcome to',
      '',
      '00:00:01.490 --> 00:00:01.500',
      'Hello everyone welcome to',
      '',
      '00:00:01.500 --> 00:00:03.200',
      'Hello everyone welcome to',
      'the {BiReel} demo.',
      '',
      '00:00:04.500 --> 00:00:06.800',
      'Second sentence after pause.',
      '',
    ].join('\n');

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'mp4-video-bytes', 'utf8');
          await fs.writeFile(`${outputBase}.en.vtt`, rollingVtt, 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: {
          apiKey: 'sk-valid-key',
          baseUrl: stub.baseUrl,
        },
      }),
    });

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const res = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({
            videoId: 'autoEn00001',
            title: 'Auto: Subtitles <Test>?',
          }),
          qualityHeight: 1080,
          subtitleTrack: {
            id: 'auto:en',
            languageCode: 'en',
            languageName: '英语 (en)',
            origin: 'auto',
            isChinese: false,
          },
        }),
      });
      expect(res.status).toBe(201);
      const created = (await res.json()) as Job;

      await waitForCondition(async () => {
        const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
        return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
      });

      const finalJobs = ((await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] }).jobs;
      const doneJob = finalJobs.find((j) => j.id === created.id)!;

      // Verify DeepSeek request contract: deepseek-flash + thinking disabled
      expect(stub.requests).toHaveLength(1);
      expect(stub.requests[0]!.url).toBe('/chat/completions');
      expect(stub.requests[0]!.headers.authorization).toBe('Bearer sk-valid-key');
      expect(stub.requests[0]!.bodyJson).toMatchObject({
        model: 'deepseek-flash',
        thinking: { type: 'disabled' },
      });

      // Verify disk layout: .mp4 + exact basename .ass at root (NO root .srt), source/*.srt intact
      const videoFolder = path.join(harness.defaultDownloadDir, 'Auto Subtitles Test [autoEn00001]');
      const rootEntries = (await fs.readdir(videoFolder)).sort();
      expect(rootEntries).toEqual([
        'Auto Subtitles Test.ass',
        'Auto Subtitles Test.mp4',
        'source',
      ]);
      const sourceEntries = await fs.readdir(path.join(videoFolder, 'source'));
      expect(sourceEntries).toEqual(['Auto Subtitles Test.en.srt']);

      expect(doneJob.output.bilingualSubtitlePath).toBe(
        path.join(videoFolder, 'Auto Subtitles Test.ass'),
      );
      expect(doneJob.output.sourceSubtitlePath).toBe(
        path.join(videoFolder, 'source', 'Auto Subtitles Test.en.srt'),
      );
      expect(doneJob.translationProgress).toEqual({ completedCues: 2, totalCues: 2 });

      // Verify .ass content has preprocessed 2 cues (deduped & merged), Chinese on top, source below, escaped braces
      const assContent = await fs.readFile(path.join(videoFolder, 'Auto Subtitles Test.ass'), 'utf8');
      expect(assContent).toContain('[V4+ Styles]');
      const dialogues = assContent.split('\n').filter((l) => l.startsWith('Dialogue:'));
      expect(dialogues).toHaveLength(2);
      expect(dialogues[0]).toContain(
        '译文[1]：Hello everyone welcome to the ｛BiReel｝ demo.\\N{\\rSourceSub}Hello everyone welcome to the ｛BiReel｝ demo.',
      );
      expect(dialogues[1]).toContain(
        '译文[2]：Second sentence after pause.\\N{\\rSourceSub}Second sentence after pause.',
      );

      // Verify SSE streamed translating progress and completion
      expect(
        sse.events.some(
          (ev) =>
            ev.type === 'job_updated' &&
            ev.job.id === created.id &&
            ev.job.status === 'translating' &&
            ev.job.translationProgress?.totalCues === 2,
        ),
      ).toBe(true);
      expect(
        sse.events.some(
          (ev) =>
            ev.type === 'job_updated' &&
            ev.job.id === created.id &&
            ev.job.status === 'completed' &&
            ev.job.translationProgress?.completedCues === 2,
        ),
      ).toBe(true);
    } finally {
      sse.close();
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
      req.on('end', async () => {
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
      });
    });
    rawServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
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

    // Submit Video A (non-Chinese -> will pause inside translating)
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

    await transAStarted.promise;

    // While Video A is translating, submit Video B (no subtitle) AND Video C (non-Chinese)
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

    // Video B MUST finish downloading and complete while Video A is STILL translating,
    // and Video C MUST finish downloading and wait in queued_translation!
    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      const a = list.jobs.find((j) => j.id === jobA.id);
      const b = list.jobs.find((j) => j.id === jobB.id);
      const c = list.jobs.find((j) => j.id === jobC.id);
      return a?.status === 'translating' && b?.status === 'completed' && c?.status === 'queued_translation';
    });

    // Release Video A -> Video A completes, then Video C translates and completes serially
    transAGate.resolve();

    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      return list.jobs.every((j) => j.status === 'completed');
    });

    expect(maxTranslationConcurrency).toBe(1);
  });

  it('retries transient single-batch failure automatically, and on final failure marks translation_failed while preserving video and source/*.srt intact', async () => {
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

    // 1. Transient 429 -> retries and succeeds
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

    // 2. Permanent 402 -> translation_failed with files preserved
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

    // Verify downloaded video and source/*.srt are completely intact and no .ass was created
    const failFolder = path.join(harness.defaultDownloadDir, 'Balance Failure [permFail002]');
    expect((await fs.readdir(failFolder)).sort()).toEqual(['Balance Failure.mp4', 'source']);
    expect(await fs.readFile(path.join(failFolder, 'Balance Failure.mp4'), 'utf8')).toBe(
      'precious-video-data',
    );
    expect(
      await fs.readFile(path.join(failFolder, 'source', 'Balance Failure.en.srt'), 'utf8'),
    ).toContain('FailPermanently');
  });

  it('exposes abortActiveTranslation and enqueueTranslation hooks cleanly for Ticket #7 cancel and retry flows', async () => {
    const started = createDeferred<void>();
    let shouldHang = true;

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        const targetCues = extractTargetCues(body);
        if (shouldHang) {
          started.resolve();
          // Hang until client aborts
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
                    translations: targetCues.map((c) => ({ index: c.index, text: `重试译文 ${c.index}` })),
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
          await fs.writeFile(`${outputBase}.mp4`, 'hook-video', 'utf8');
          await fs.writeFile(
            `${outputBase}.en.srt`,
            '1\n00:00:01,000 --> 00:00:02,500\nHook test line\n',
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
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-hook-test', baseUrl: stubUrl },
      }),
    });

    const job = (await (
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'hookVid0001', title: 'Hook Test' }),
          qualityHeight: 1080,
          subtitleTrack: {
            id: 'manual:en',
            languageCode: 'en',
            languageName: '英语 (en)',
            origin: 'manual',
            isChinese: false,
          },
        }),
      })
    ).json()) as Job;

    await started.promise;

    // Ticket #7 cancel hook: abort active translation
    const aborted = harness.app.jobOrchestrator.abortActiveTranslation(job.id);
    expect(aborted).toBe(true);

    // Ticket #7 retry-translation hook: reset status to queued_translation and re-enqueue
    shouldHang = false;
    await harness.app.jobOrchestrator.updateJob(job.id, (current) => ({
      ...current,
      status: 'queued_translation',
      errorMessage: null,
    }));
    harness.app.jobOrchestrator.enqueueTranslation(job.id);

    await waitForCondition(async () => {
      const current = await harness.app.jobOrchestrator.getJob(job.id);
      return current?.status === 'completed';
    });

    const done = await harness.app.jobOrchestrator.getJob(job.id);
    expect(done?.output.bilingualSubtitlePath).toMatch(/Hook Test\.ass$/);
  });
});
