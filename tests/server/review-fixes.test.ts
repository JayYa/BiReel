import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, JobsListResponse, SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import { postDeepSeekJson } from '../../src/server/deepseek.js';
import {
  buildYtDlpDownloadArgs,
  buildYtDlpInspectArgs,
  createSystemHostAdapter,
  type YtDlpDownloadOptions,
  type YtDlpDownloadProgress,
} from '../../src/server/hostAdapter.js';
import { SettingsStore } from '../../src/server/settingsStore.js';
import { createDeepSeekStubServer, createTestApp, type DeepSeekStubServer, type TestAppHarness } from '../helpers/testEnv.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';

function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  const videoId = overrides.videoId ?? 'dQw4w9WgXcQ';
  return {
    videoId,
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'Review Regression Video',
    channel: overrides.channel ?? 'BiReel Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: overrides.durationSeconds ?? 120,
    durationText: overrides.durationText ?? '02:00',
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

function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  return args[idx + 1]!.replace(/\.%\(ext\)s$/, '');
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Code review regression tests (Standards + Spec)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];
  const tempDirs: string[] = [];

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
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('rejects invalid/non-YouTube canonicalUrl and flag-injection languageCode on POST /api/jobs, and inserts -- before URLs in yt-dlp args', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'ok-mp4', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(app);

    // 1. Flag injection in canonicalUrl
    const flagUrlRes = await fetch(`${app.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ canonicalUrl: '--exec=calc.exe' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(flagUrlRes.status).toBe(400);

    // 2. Non-YouTube host in canonicalUrl
    const evilHostRes = await fetch(`${app.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ canonicalUrl: 'https://evil.example.com/watch?v=dQw4w9WgXcQ' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(evilHostRes.status).toBe(400);

    // 3. Flag injection / invalid chars in subtitleTrack.languageCode
    for (const badLang of ['--exec', '-o', 'en;whoami', 'en/../../etc', 'en us']) {
      const badLangRes = await fetch(`${app.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo(),
          qualityHeight: 1080,
          subtitleTrack: {
            id: `manual:${badLang}`,
            languageCode: badLang,
            languageName: badLang,
            origin: 'manual',
            isChinese: true,
          },
        }),
      });
      expect(badLangRes.status).toBe(400);
    }

    // 4. Valid job passes -- immediately before canonicalUrl in yt-dlp args
    const validRes = await fetch(`${app.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'safeUrl0001',
          canonicalUrl: 'https://youtu.be/safeUrl0001?list=PLignored',
        }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(validRes.status).toBe(201);
    const created = (await validRes.json()) as Job;
    expect(created.canonicalUrl).toBe('https://www.youtube.com/watch?v=safeUrl0001');

    await waitForCondition(async () => {
      const list = (await (await fetch(`${app.baseUrl}/api/jobs`)).json()) as JobsListResponse;
      return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
    });

    const args = app.hostCalls.downloadWithYtDlpCalls[0]!.args;
    expect(args.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=safeUrl0001']);

    // 5. Direct arg builder checks: -- terminator present and not duplicated
    const inspectArgs = buildYtDlpInspectArgs({
      url: 'https://www.youtube.com/watch?v=safeUrl0001',
      cookieArgs: ['--cookies-from-browser', 'edge'],
    });
    expect(inspectArgs.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=safeUrl0001']);

    const downloadArgsFromRaw = buildYtDlpDownloadArgs({
      args: ['-f', 'best', 'https://www.youtube.com/watch?v=safeUrl0001'],
      cookieArgs: [],
    });
    expect(downloadArgsFromRaw.slice(-2)).toEqual([
      '--',
      'https://www.youtube.com/watch?v=safeUrl0001',
    ]);

    const downloadArgsAlreadyTerminated = buildYtDlpDownloadArgs({
      args: ['-f', 'best', '--', 'https://www.youtube.com/watch?v=safeUrl0001'],
      cookieArgs: [],
    });
    expect(downloadArgsAlreadyTerminated.filter((a) => a === '--')).toHaveLength(1);
  });

  it('derives subtitleTrack.isChinese server-side from languageCode regardless of client-supplied boolean', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          await fs.writeFile(
            `${outputBase}.zh-Hans.vtt`,
            'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n中文字幕\n',
            'utf8',
          );
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(app);

    // No DeepSeek API key configured:
    // 1. Spoofing isChinese=true on an English track MUST be overridden to false and blocked by API key guard
    const spoofedEnRes = await fetch(`${app.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'spoofEn0001' }),
        qualityHeight: 1080,
        subtitleTrack: {
          id: 'manual:en',
          languageCode: 'en',
          languageName: '英语 (en)',
          origin: 'manual',
          isChinese: true,
        },
      }),
    });
    expect(spoofedEnRes.status).toBe(400);
    const spoofedErr = (await spoofedEnRes.json()) as { code?: string };
    expect(spoofedErr.code).toBe('MISSING_DEEPSEEK_API_KEY');

    // 2. Spoofing isChinese=false on a zh-Hans track MUST be overridden to true and succeed without API key
    const spoofedZhRes = await fetch(`${app.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'spoofZh0002', title: 'Chinese Spoof Test' }),
        qualityHeight: 1080,
        subtitleTrack: {
          id: 'manual:zh-Hans',
          languageCode: 'zh-Hans',
          languageName: '简体中文 (zh-Hans)',
          origin: 'manual',
          isChinese: false,
        },
      }),
    });
    expect(spoofedZhRes.status).toBe(201);
    const createdZh = (await spoofedZhRes.json()) as Job;
    expect(createdZh.subtitleTrack?.isChinese).toBe(true);

    await waitForCondition(async () => {
      const list = (await (await fetch(`${app.baseUrl}/api/jobs`)).json()) as JobsListResponse;
      return list.jobs.find((j) => j.id === createdZh.id)?.status === 'completed';
    });
  });

  it('serves POST /api/inspect (Spec path) identically to POST /api/videos/inspect', async () => {
    const sampleJson = JSON.stringify({
      id: 'dQw4w9WgXcQ',
      title: 'Inspect Alias Test',
      duration: 60,
      formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080 }],
    });

    const app = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return sampleJson;
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
    });
    expect(res.status).toBe(200);
    const video = (await res.json()) as SourceVideo;
    expect(video.videoId).toBe('dQw4w9WgXcQ');
    expect(video.title).toBe('Inspect Alias Test');
  });

  it('cleans stale conflicting root subtitle files (.srt vs .ass) when re-running the same Source Video across subtitle modes', async () => {
    const stub = await createDeepSeekStubServer(() => ({
      status: 200,
      body: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({
                translations: [{ index: 1, text: '你好世界' }],
              }),
            },
          },
        ],
      },
    }));
    stubs.push(stub);

    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          const subLangIdx = options.args.indexOf('--sub-langs');
          const lang = subLangIdx !== -1 ? options.args[subLangIdx + 1] : null;
          if (lang === 'zh-Hans') {
            await fs.writeFile(
              `${outputBase}.zh-Hans.srt`,
              '1\n00:00:01,000 --> 00:00:03,000\n原始中文\n',
              'utf8',
            );
          } else if (lang === 'en') {
            await fs.writeFile(
              `${outputBase}.en.srt`,
              '1\n00:00:01,000 --> 00:00:03,000\nHello world\n',
              'utf8',
            );
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-rerun-clean', baseUrl: stub.baseUrl } }),
    });

    const video = makeSourceVideo({ videoId: 'rerunSub001', title: 'Mode Switch Video' });
    const zhTrack: SubtitleTrack = {
      id: 'manual:zh-Hans',
      languageCode: 'zh-Hans',
      languageName: '简体中文 (zh-Hans)',
      origin: 'manual',
      isChinese: true,
    };
    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };

    const submitAndWait = async (subtitleTrack: SubtitleTrack | null): Promise<Job> => {
      const res = await fetch(`${app.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack }),
      });
      expect(res.status).toBe(201);
      const created = (await res.json()) as Job;
      await waitForCondition(async () => {
        const list = (await (await fetch(`${app.baseUrl}/api/jobs`)).json()) as JobsListResponse;
        return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
      });
      return created;
    };

    // Run 1: Chinese -> root has .srt only
    const job1 = await submitAndWait(zhTrack);
    const folder = job1.output.videoFolder;
    expect((await fs.readdir(folder)).sort()).toEqual([
      'Mode Switch Video.mp4',
      'Mode Switch Video.srt',
    ]);

    // Run 2: Non-Chinese -> stale root .srt MUST be removed; root has .ass + source/
    await submitAndWait(enTrack);
    expect((await fs.readdir(folder)).sort()).toEqual([
      'Mode Switch Video.ass',
      'Mode Switch Video.mp4',
      'source',
    ]);

    // Run 3: Chinese -> stale root .ass MUST be removed; root has .srt
    await submitAndWait(zhTrack);
    const run3Root = (await fs.readdir(folder)).filter((f) => f !== 'source').sort();
    expect(run3Root).toEqual(['Mode Switch Video.mp4', 'Mode Switch Video.srt']);

    // Run 4: No subtitle -> stale root .srt MUST be removed
    await submitAndWait(null);
    const run4Root = (await fs.readdir(folder)).filter((f) => f !== 'source').sort();
    expect(run4Root).toEqual(['Mode Switch Video.mp4']);
  });

  it('enforces strict serial concurrency=1 even when multiple jobs are enqueued simultaneously', async () => {
    let activeDownloads = 0;
    let maxConcurrentDownloads = 0;

    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          activeDownloads += 1;
          maxConcurrentDownloads = Math.max(maxConcurrentDownloads, activeDownloads);
          try {
            const outputBase = extractOutputBase(options.args);
            await new Promise((resolve) => setTimeout(resolve, 40));
            await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          } finally {
            activeDownloads -= 1;
          }
        },
      },
    });
    harnesses.push(app);

    // Seed two queued jobs directly and call enqueueDownload back-to-back synchronously
    const now = new Date().toISOString();
    const makeQueuedJob = (id: string, videoId: string): Job => ({
      id,
      videoId,
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
      title: `Concurrent ${videoId}`,
      channel: 'Test',
      thumbnailUrl: null,
      durationSeconds: 30,
      durationText: '00:30',
      qualityHeight: 1080,
      qualityLabel: '1080p',
      subtitleTrack: null,
      status: 'queued_download',
      downloadProgress: {
        percent: null,
        speedText: null,
        totalSizeText: null,
        downloadedText: null,
        etaText: null,
      },
      translationProgress: null,
      output: {
        videoFolder: path.join(app.defaultDownloadDir, `Concurrent ${videoId} [${videoId}]`),
        baseFileName: `Concurrent ${videoId}`,
        videoFilePath: null,
        chineseSubtitlePath: null,
        sourceSubtitlePath: null,
        bilingualSubtitlePath: null,
      },
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    });

    await app.app.jobStore.add(makeQueuedJob('serial-job-1', 'serJob00001'));
    await app.app.jobStore.add(makeQueuedJob('serial-job-2', 'serJob00002'));
    await app.app.jobStore.add(makeQueuedJob('serial-job-3', 'serJob00003'));

    // Synchronously trigger three enqueues in the exact same tick
    app.app.jobOrchestrator.enqueueDownload('serial-job-1');
    app.app.jobOrchestrator.enqueueDownload('serial-job-2');
    app.app.jobOrchestrator.enqueueDownload('serial-job-3');

    await waitForCondition(async () => {
      const jobs = await app.app.jobStore.list();
      return jobs.length === 3 && jobs.every((j) => j.status === 'completed');
    });

    expect(maxConcurrentDownloads).toBe(1);
  });

  it('prevents cancel vs. completion/failure status write-back race atomically', async () => {
    const downloadStarted = createDeferred<void>();
    const abortObserved = createDeferred<void>();
    const allowDownloadReturn = createDeferred<void>();
    const downloadFinished = createDeferred<void>();

    const app = await createTestApp({
      hostOverrides: {
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          downloadStarted.resolve();
          options.signal?.addEventListener('abort', () => abortObserved.resolve(), { once: true });
          try {
            // Wait until explicitly released AFTER cancel commits, simulating a late failure return
            await allowDownloadReturn.promise;
            return { exitCode: 1, stdout: '', stderr: 'ERROR: late failure after cancel' };
          } finally {
            downloadFinished.resolve();
          }
        },
      },
    });
    harnesses.push(app);

    try {
      const createRes = await fetch(`${app.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'raceCan0001', title: 'Cancel Race Video' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const job = (await createRes.json()) as Job;
      await downloadStarted.promise;

      // Issue cancel while download is still running; once abort fires, release late non-zero return
      const cancelPromise = fetch(`${app.baseUrl}/api/jobs/${job.id}/cancel`, { method: 'POST' });
      await abortObserved.promise;
      allowDownloadReturn.resolve();

      const cancelRes = await cancelPromise;
      expect(cancelRes.status).toBe(200);

      // Wait deterministically for the download worker return + any store persistence to settle
      await downloadFinished.promise;
      await new Promise((resolve) => setImmediate(resolve));
      await app.app.jobStore.flush();
      const latest = await app.app.jobStore.getById(job.id);
      expect(latest?.status).toBe('cancelled');
      expect(latest?.errorMessage).toBeNull();

      // Also verify cancelling a finished job is rejected atomically (409) without overwriting status
      await app.app.jobStore.update(job.id, (current) => ({ ...current, status: 'completed' }));
      const cancelCompletedRes = await fetch(`${app.baseUrl}/api/jobs/${job.id}/cancel`, {
        method: 'POST',
      });
      expect(cancelCompletedRes.status).toBe(409);
      const afterReject = await app.app.jobStore.getById(job.id);
      expect(afterReject?.status).toBe('completed');
    } finally {
      allowDownloadReturn.resolve();
    }
  });

  it('serializes concurrent SettingsStore updates cleanly without losing fields or leaking .tmp files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-settings-race-'));
    tempDirs.push(dir);

    const store = new SettingsStore({ dataDir: dir });

    await Promise.all([
      store.update({ binaries: { ytDlpPath: 'C:\\Tools\\yt-dlp.exe' } }),
      store.update({ binaries: { ffmpegPath: 'C:\\Tools\\ffmpeg.exe' } }),
      store.update({ deepseek: { apiKey: 'sk-concurrent-key', model: 'deepseek-chat' } }),
      store.update({ defaultDownloadDir: path.join(dir, 'videos') }),
      store.update({ cookieSource: { mode: 'browser', browser: 'edge' } }),
    ]);

    const config = await store.getConfig();
    expect(config.binaries.ytDlpPath).toBe('C:\\Tools\\yt-dlp.exe');
    expect(config.binaries.ffmpegPath).toBe('C:\\Tools\\ffmpeg.exe');
    expect(config.deepseek.apiKey).toBe('sk-concurrent-key');
    expect(config.deepseek.model).toBe('deepseek-chat');
    expect(config.defaultDownloadDir).toBe(path.join(dir, 'videos'));
    expect(config.cookieSource).toEqual({ mode: 'browser', browser: 'edge' });

    // Re-read from disk in a fresh SettingsStore to ensure valid JSON persisted
    const reloaded = new SettingsStore({ dataDir: dir });
    expect(await reloaded.getConfig()).toEqual(config);

    // Zero leftover .tmp files
    const entries = await fs.readdir(dir);
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('rejects postDeepSeekJson promptly on premature response close (!res.complete) instead of hanging', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': '500',
      });
      res.write('{"partial": true');
      setTimeout(() => {
        res.destroy();
      }, 20);
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const port = (server.address() as AddressInfo).port;

    await expect(
      postDeepSeekJson({
        url: `http://127.0.0.1:${port}/chat/completions`,
        apiKey: 'sk-test',
        payload: { model: 'deepseek-flash', messages: [] },
        timeoutMs: 3000,
      }),
    ).rejects.toThrow();
  });

  it('buffers cross-chunk progress lines and caps retained logs in system hostAdapter.downloadWithYtDlp', async () => {
    const adapter = createSystemHostAdapter();
    const progressEvents: YtDlpDownloadProgress[] = [];

    // Emit a single progress line split across two stdout chunks, plus a large payload to test log capping
    const inlineScript = [
      'process.stdout.write("[download]  42.");',
      'setTimeout(() => {',
      '  process.stdout.write("5% of ~100.00MiB at    3.20MiB/s ETA 00:12\\n");',
      '  process.stdout.write("A".repeat(400000) + "\\nTAIL_MARKER\\n");',
      '}, 30);',
    ].join(' ');

    const result = await adapter.downloadWithYtDlp({
      ytDlpPath: process.execPath,
      args: ['-e', inlineScript],
      onProgress(p) {
        progressEvents.push(p);
      },
    });

    expect(result.exitCode).toBe(0);
    expect(
      progressEvents.some(
        (p) => p.percent === 42.5 && p.speedText === '3.20MiB/s' && p.etaText === '00:12',
      ),
    ).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(262_144);
    expect(result.stdout).toContain('TAIL_MARKER');

    // Also verify AbortSignal terminates a running subprocess deterministically once it starts
    const abortController = new AbortController();
    const abortedResult = await adapter.downloadWithYtDlp({
      ytDlpPath: process.execPath,
      args: [
        '-e',
        'process.stdout.write("[download]  10.0% of ~10.00MiB at 1.00MiB/s ETA 00:09\\n"); setInterval(() => {}, 60000);',
      ],
      signal: abortController.signal,
      onProgress() {
        abortController.abort();
      },
    });
    expect(abortController.signal.aborted).toBe(true);
    expect(abortedResult.exitCode).not.toBe(0);
  });
});
