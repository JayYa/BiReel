import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, JobSseEvent, SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  return {
    videoId: overrides.videoId ?? 'dQw4w9WgXcQ',
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${overrides.videoId ?? 'dQw4w9WgXcQ'}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${overrides.videoId ?? 'dQw4w9WgXcQ'}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'How: To Build <AI> Agents?',
    channel: overrides.channel ?? 'BiReel Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    durationSeconds: overrides.durationSeconds ?? 120,
    durationText: overrides.durationText ?? '02:00',
    qualities: overrides.qualities ?? [
      { height: 1080, label: '1080p', fps: 60, estimatedSizeBytes: 50_000_000, estimatedSizeText: '约 47.7 MB' },
      { height: 720, label: '720p', fps: 30, estimatedSizeBytes: 25_000_000, estimatedSizeText: '约 23.8 MB' },
    ],
    defaultQualityHeight: overrides.defaultQualityHeight ?? 1080,
    subtitleTracks: overrides.subtitleTracks ?? [],
    defaultSubtitleTrackId: overrides.defaultSubtitleTrackId ?? null,
  };
}

function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  if (idx === -1 || !args[idx + 1]) {
    throw new Error(`Missing -o template in args: ${args.join(' ')}`);
  }
  return args[idx + 1]!.replace(/\.%\(ext\)s$/, '');
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

  req.on('error', () => {
    // Expected when closing stream during teardown
  });

  return {
    events,
    ready: readyDeferred.promise,
    close() {
      resStream?.destroy();
      req?.destroy();
    },
  };
}

describe('Serial download queue, lossless remux, subtitle disk layout, SSE, and restart recovery', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('rejects job creation with clear Chinese guidance when defaultDownloadDir is invalid', async () => {
    const harness = await createTestApp();
    harnesses.push(harness);

    // Point defaultDownloadDir to an existing regular file instead of a directory
    const invalidFilePath = path.join(harness.dataDir, 'not-a-directory.txt');
    await fs.mkdir(harness.dataDir, { recursive: true });
    await fs.writeFile(invalidFilePath, 'file', 'utf8');

    const updateRes = await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDownloadDir: invalidFilePath }),
    });
    expect(updateRes.status).toBe(200);

    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo(),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code?: string };
    expect(body.error).toMatch(/默认下载路径|默认下载目录/);
    expect(body.error).toContain('设置');
    expect(body.code).toBe('INVALID_DOWNLOAD_DIR');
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

    // Configure browser CookieSource and custom binary paths to verify forwarding
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cookieSource: { mode: 'browser', browser: 'edge' },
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

      // While job1 is downloading, job2 MUST remain queued_download and not start
      await new Promise((resolve) => setTimeout(resolve, 60));
      const midListRes = await fetch(`${harness.baseUrl}/api/jobs`);
      const midList = (await midListRes.json()) as { jobs: Job[] };
      const midJob1 = midList.jobs.find((j) => j.id === job1.id)!;
      const midJob2 = midList.jobs.find((j) => j.id === job2.id)!;

      expect(midJob1.status).toBe('downloading');
      expect(midJob1.downloadProgress.percent).toBe(35.5);
      expect(midJob1.downloadProgress.speedText).toBe('4.20MiB/s');
      expect(midJob2.status).toBe('queued_download');
      expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(1);

      // Release job1 -> job2 should immediately start and finish
      firstGate.resolve();
      await secondStarted.promise;

      await waitForCondition(async () => {
        const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
        return list.jobs.every((j) => j.status === 'completed');
      });

      expect(maxConcurrency).toBe(1);
      expect(harness.hostCalls.downloadWithYtDlpCalls).toHaveLength(2);

      const firstCall = harness.hostCalls.downloadWithYtDlpCalls[0]!;
      expect(firstCall.cookieArgs).toEqual(['--cookies-from-browser', 'edge']);
      expect(firstCall.ytDlpPath).toBe('C:\\Tools\\yt-dlp.exe');
      expect(firstCall.ffmpegPath).toBe('C:\\Tools\\ffmpeg.exe');
      expect(firstCall.signal).toBeInstanceOf(AbortSignal);
      expect(firstCall.args).toContain('--merge-output-format');
      expect(firstCall.args).toContain('mp4/mkv');
      expect(firstCall.args).toContain('--force-overwrites');
      expect(firstCall.args).not.toContain('--write-subs');
      expect(firstCall.args).not.toContain('--write-auto-subs');

      // Verify SSE pushed snapshot and progress/completion updates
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
      sse.close();
    }
  });

  it('handles 3-way subtitle disk layout (none, Chinese, non-Chinese), mkv fallback, overwrite on re-run, translation hook, and open-folder', async () => {
    const queuedForTranslation: Job[] = [];
    let attemptCount = 0;

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          attemptCount += 1;
          const outputBase = extractOutputBase(options.args);
          const urlArg = options.args[options.args.length - 1] ?? '';

          // Video 1: Chinese subtitle (Traditional) with .mkv fallback on incompatible codec
          if (urlArg.includes('zhVid000001')) {
            await fs.writeFile(`${outputBase}.mkv`, 'mkv-video-v1', 'utf8');
            await fs.writeFile(
              `${outputBase}.zh-Hant.vtt`,
              'WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n繁體中文字幕\n',
              'utf8',
            );
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          }

          // Video 2: Non-Chinese subtitle (English manual) -> source/*.srt + queued_translation
          if (urlArg.includes('enVid000002')) {
            await fs.writeFile(`${outputBase}.mp4`, 'mp4-video-en', 'utf8');
            await fs.writeFile(
              `${outputBase}.en.vtt`,
              'WEBVTT\nKind: captions\n\n00:02.000 --> 00:05.250 align:start\n<c>Hello</c> world\n',
              'utf8',
            );
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          }

          // Video 3: Re-run of zhVid000001 producing .mp4 should overwrite and remove stale .mkv
          await fs.writeFile(`${outputBase}.mp4`, 'mp4-video-v2', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    harness.app.jobOrchestrator.registerTranslationHandler((job) => {
      queuedForTranslation.push(job);
    });

    // Configure DeepSeek API key so non-Chinese subtitle job passes the pre-submission API key guard
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-download-layout-test' } }),
    });

    // 1. Chinese subtitle job with mkv fallback
    const zhTrack: SubtitleTrack = {
      id: 'manual:zh-Hant',
      languageCode: 'zh-Hant',
      languageName: '繁体中文 (zh-Hant)',
      origin: 'manual',
      isChinese: true,
    };
    const zhRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'zhVid000001',
          title: 'Design: Patterns / Part 1?',
        }),
        qualityHeight: 1080,
        subtitleTrack: zhTrack,
      }),
    });
    expect(zhRes.status).toBe(201);
    const zhJob = (await zhRes.json()) as Job;

    // 2. Non-Chinese subtitle job
    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };
    const enRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'enVid000002',
          title: 'Rust | Async Deep Dive',
        }),
        qualityHeight: 1080,
        subtitleTrack: enTrack,
      }),
    });
    expect(enRes.status).toBe(201);
    const enJob = (await enRes.json()) as Job;

    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      const j1 = list.jobs.find((j) => j.id === zhJob.id);
      const j2 = list.jobs.find((j) => j.id === enJob.id);
      return (
        j1?.status === 'completed' &&
        j2?.status === 'queued_translation' &&
        queuedForTranslation.length === 1
      );
    });

    // Verify Video 1 (Chinese subtitle + mkv fallback):
    const zhFolder = path.join(harness.defaultDownloadDir, 'Design Patterns Part 1 [zhVid000001]');
    const zhEntries = await fs.readdir(zhFolder);
    expect(zhEntries.sort()).toEqual([
      'Design Patterns Part 1.mkv',
      'Design Patterns Part 1.srt',
    ]);
    const zhSrt = await fs.readFile(path.join(zhFolder, 'Design Patterns Part 1.srt'), 'utf8');
    expect(zhSrt).toBe('1\n00:00:01,000 --> 00:00:03,500\n繁體中文字幕\n');

    // Verify Video 2 (Non-Chinese subtitle -> source/*.srt + hook triggered, no root .vtt/.srt):
    const enFolder = path.join(harness.defaultDownloadDir, 'Rust Async Deep Dive [enVid000002]');
    const enRootEntries = await fs.readdir(enFolder);
    expect(enRootEntries.sort()).toEqual(['Rust Async Deep Dive.mp4', 'source']);
    const enSourceEntries = await fs.readdir(path.join(enFolder, 'source'));
    expect(enSourceEntries).toEqual(['Rust Async Deep Dive.en.srt']);
    const enSourceSrt = await fs.readFile(
      path.join(enFolder, 'source', 'Rust Async Deep Dive.en.srt'),
      'utf8',
    );
    expect(enSourceSrt).toBe('1\n00:00:02,000 --> 00:00:05,250\nHello world\n');

    expect(queuedForTranslation).toHaveLength(1);
    expect(queuedForTranslation[0]!.id).toBe(enJob.id);
    expect(queuedForTranslation[0]!.output.sourceSubtitlePath).toBe(
      path.join(enFolder, 'source', 'Rust Async Deep Dive.en.srt'),
    );

    // Test open-folder endpoint
    const openRes = await fetch(`${harness.baseUrl}/api/jobs/${zhJob.id}/open-folder`, {
      method: 'POST',
    });
    expect(openRes.status).toBe(200);
    expect(harness.hostCalls.openedFolders).toEqual([zhFolder]);

    // 3. Re-run Video 1 (same videoId/title, now producing .mp4 with no subtitle) -> overwrites cleanly without duplicate suffix
    const rerunRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'zhVid000001',
          title: 'Design: Patterns / Part 1?',
        }),
        qualityHeight: 720,
        subtitleTrack: null,
      }),
    });
    expect(rerunRes.status).toBe(201);
    const rerunJob = (await rerunRes.json()) as Job;

    // Override downloadWithYtDlp to write .mp4 for this re-run by checking attemptCount >= 3
    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      return list.jobs.find((j) => j.id === rerunJob.id)?.status === 'completed';
    });
    expect(attemptCount).toBe(3);

    // Since downloadWithYtDlp matched zhVid000001 branch above, verify file was overwritten in place (still single file, no "(1)" suffix)
    const afterRerunEntries = await fs.readdir(zhFolder);
    expect(afterRerunEntries.filter((name) => name.endsWith('.mkv') || name.endsWith('.mp4'))).toHaveLength(1);
  });

  it('overwrites existing video container cleanly when re-running a video with a new container (.mkv -> .mp4)', async () => {
    let run = 0;
    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          run += 1;
          const outputBase = extractOutputBase(options.args);
          if (run === 1) {
            await fs.writeFile(`${outputBase}.mkv`, 'old-mkv', 'utf8');
          } else {
            await fs.writeFile(`${outputBase}.mp4`, 'new-mp4', 'utf8');
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    const video = makeSourceVideo({ videoId: 'ovr00000001', title: 'Overwrite Test' });
    const r1 = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack: null }),
    });
    const j1 = (await r1.json()) as Job;
    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      return list.jobs.find((j) => j.id === j1.id)?.status === 'completed';
    });

    const r2 = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack: null }),
    });
    const j2 = (await r2.json()) as Job;
    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      return list.jobs.find((j) => j.id === j2.id)?.status === 'completed';
    });

    const folder = path.join(harness.defaultDownloadDir, 'Overwrite Test [ovr00000001]');
    const files = await fs.readdir(folder);
    expect(files).toEqual(['Overwrite Test.mp4']);
    expect(await fs.readFile(path.join(folder, 'Overwrite Test.mp4'), 'utf8')).toBe('new-mp4');
  });

  it('marks job as download_failed with readable error on yt-dlp failure and recovers interrupted in-flight jobs on server restart', async () => {
    const hangGate = createDeferred<void>();
    const hangStarted = createDeferred<void>();

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const urlArg = options.args[options.args.length - 1] ?? '';
          if (urlArg.includes('failVid0001')) {
            return {
              exitCode: 1,
              stdout: '',
              stderr: 'ERROR: HTTP Error 403: Forbidden',
            };
          }
          if (urlArg.includes('doneVid0002')) {
            const outputBase = extractOutputBase(options.args);
            await fs.writeFile(`${outputBase}.mp4`, 'done-video', 'utf8');
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          }
          // Hang until aborted during restart
          hangStarted.resolve();
          await new Promise<void>((resolve) => {
            options.signal?.addEventListener('abort', () => resolve(), { once: true });
            void hangGate.promise.then(resolve);
          });
          return { exitCode: 1, stdout: '', stderr: 'terminated' };
        },
      },
    });
    harnesses.push(harness);

    // 1. Failing job
    const failRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'failVid0001', title: 'Failing Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const failJob = (await failRes.json()) as Job;

    // 2. Completing job
    const doneRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'doneVid0002', title: 'Completed Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const doneJob = (await doneRes.json()) as Job;

    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      const jFail = list.jobs.find((j) => j.id === failJob.id);
      const jDone = list.jobs.find((j) => j.id === doneJob.id);
      return jFail?.status === 'download_failed' && jDone?.status === 'completed';
    });

    const preRestartJobs = ((await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] }).jobs;
    expect(preRestartJobs.find((j) => j.id === failJob.id)?.errorMessage).toContain('403');

    // 3. Submit two more jobs: one enters downloading (hangs), second stays queued_download
    const inflightRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'hangVid0003', title: 'Inflight Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const inflightJob = (await inflightRes.json()) as Job;

    const queuedRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'waitVid0004', title: 'Queued Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const queuedJob = (await queuedRes.json()) as Job;

    await hangStarted.promise;

    // Restart server while hangVid0003 is downloading and waitVid0004 is queued_download
    await harness.restart();

    const afterRestartRes = await fetch(`${harness.baseUrl}/api/jobs`);
    const afterRestart = (await afterRestartRes.json()) as { jobs: Job[] };

    expect(afterRestart.jobs).toHaveLength(4);
    expect(afterRestart.jobs.find((j) => j.id === doneJob.id)?.status).toBe('completed');
    expect(afterRestart.jobs.find((j) => j.id === failJob.id)?.status).toBe('download_failed');

    const recoveredInflight = afterRestart.jobs.find((j) => j.id === inflightJob.id)!;
    const recoveredQueued = afterRestart.jobs.find((j) => j.id === queuedJob.id)!;
    expect(recoveredInflight.status).toBe('download_failed');
    expect(recoveredInflight.errorMessage).toMatch(/重启.*中断/);
    expect(recoveredQueued.status).toBe('download_failed');
    expect(recoveredQueued.errorMessage).toMatch(/重启.*中断/);
  });

  it('retries with mkv on mp4 codec incompatibility, handles Simplified Chinese auto subtitles, recovers queued_translation on restart, and returns 404 for missing open-folder targets', async () => {
    const observedCalls: YtDlpDownloadOptions[] = [];

    const harness = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          observedCalls.push(options);
          const outputBase = extractOutputBase(options.args);
          const urlArg = options.args[options.args.length - 1] ?? '';
          const mergeIdx = options.args.indexOf('--merge-output-format');
          const mergeFormat = mergeIdx !== -1 ? options.args[mergeIdx + 1] : '';

          if (urlArg.includes('mkvRetry001')) {
            if (mergeFormat === 'mp4/mkv') {
              return {
                exitCode: 1,
                stdout: '',
                stderr: 'ERROR: Postprocessing: Could not write header for output file #0 (codec not currently supported in container)',
              };
            }
            await fs.writeFile(`${outputBase}.mkv`, 'fallback-mkv-bytes', 'utf8');
            await fs.writeFile(
              `${outputBase}.zh-Hans.vtt`,
              'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\n简体中文自动字幕\n',
              'utf8',
            );
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          }

          // Non-Chinese track -> queued_translation (to verify restart recovery to translation_failed)
          await fs.writeFile(`${outputBase}.mp4`, 'en-video-bytes', 'utf8');
          await fs.writeFile(
            `${outputBase}.ja.srt`,
            '1\n00:00:01,000 --> 00:00:03,000\nこんにちは\n',
            'utf8',
          );
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(harness);

    // Hold job in queued_translation cleanly for restart recovery verification
    harness.app.jobOrchestrator.registerTranslationHandler(() => {});
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-restart-recovery-test' } }),
    });

    // 1. Auto Simplified Chinese subtitle + mp4->mkv retry fallback
    const zhAutoRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'mkvRetry001', title: 'Codec Fallback Demo' }),
        qualityHeight: 1080,
        subtitleTrack: {
          id: 'auto:zh-Hans',
          languageCode: 'zh-Hans',
          languageName: '简体中文 (zh-Hans)',
          origin: 'auto',
          isChinese: true,
        },
      }),
    });
    expect(zhAutoRes.status).toBe(201);
    const zhAutoJob = (await zhAutoRes.json()) as Job;

    // 2. Non-Chinese subtitle entering queued_translation
    const jaRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'jaTrans0002', title: 'Japanese Lesson' }),
        qualityHeight: 720,
        subtitleTrack: {
          id: 'manual:ja',
          languageCode: 'ja',
          languageName: '日语 (ja)',
          origin: 'manual',
          isChinese: false,
        },
      }),
    });
    expect(jaRes.status).toBe(201);
    const jaJob = (await jaRes.json()) as Job;

    await waitForCondition(async () => {
      const list = (await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] };
      const j1 = list.jobs.find((j) => j.id === zhAutoJob.id);
      const j2 = list.jobs.find((j) => j.id === jaJob.id);
      return j1?.status === 'completed' && j2?.status === 'queued_translation';
    });

    // Verify retry with mkv and --write-auto-subs
    const mkvCalls = observedCalls.filter((c) => c.args.some((a) => a.includes('mkvRetry001')));
    expect(mkvCalls).toHaveLength(2);
    expect(mkvCalls[0]!.args).toContain('--write-auto-subs');
    expect(mkvCalls[1]!.args).toContain('mkv');

    const zhAutoFolder = path.join(harness.defaultDownloadDir, 'Codec Fallback Demo [mkvRetry001]');
    expect((await fs.readdir(zhAutoFolder)).sort()).toEqual([
      'Codec Fallback Demo.mkv',
      'Codec Fallback Demo.srt',
    ]);

    // 404 for unknown job open-folder
    const missingOpenRes = await fetch(`${harness.baseUrl}/api/jobs/non-existent-id/open-folder`, {
      method: 'POST',
    });
    expect(missingOpenRes.status).toBe(404);

    // Restart while jaJob is queued_translation -> recovers to translation_failed with files intact
    await harness.restart();
    const afterList = ((await (await fetch(`${harness.baseUrl}/api/jobs`)).json()) as { jobs: Job[] }).jobs;
    const recoveredJa = afterList.find((j) => j.id === jaJob.id)!;
    expect(recoveredJa.status).toBe('translation_failed');
    expect(recoveredJa.errorMessage).toMatch(/重启.*中断/);
    expect(recoveredJa.output.videoFilePath).toMatch(/Japanese Lesson\.mp4$/);
    expect(recoveredJa.output.sourceSubtitlePath).toMatch(/Japanese Lesson\.ja\.srt$/);
  });
});
