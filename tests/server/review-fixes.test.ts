import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, JobsListResponse, SourceVideo } from '../../src/shared/types.js';
import { postDeepSeekJson } from '../../src/server/deepseek.js';
import { readJson } from '../helpers/companionExtension.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createDeferred, extractOutputBase, waitForCondition } from '../helpers/translationJobs.js';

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

describe('Code review regression tests (Standards + Spec)', () => {
  const harnesses: TestAppHarness[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop();
      if (!srv) break;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('rejects invalid/non-YouTube canonicalUrl and flag-injection languageCode on POST /api/jobs, and inserts -- before URLs in yt-dlp args', async () => {
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'ok-mp4', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);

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
    const created = await readJson<Job>(validRes);
    expect(created.canonicalUrl).toBe('https://www.youtube.com/watch?v=safeUrl0001');

    await waitForCondition(async () => {
      const list = (await (await fetch(`${app.baseUrl}/api/jobs`)).json()) as JobsListResponse;
      return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
    });

    const argv = fakeYtDlp.calls[0]!.argv;
    expect(argv.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=safeUrl0001']);
    expect(argv.filter((a) => a === '--')).toHaveLength(1);
  });

  it('derives subtitleTrack.isChinese server-side from languageCode regardless of client-supplied boolean', async () => {
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(
          `${outputBase}.zh-Hans.vtt`,
          'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n中文字幕\n',
          'utf8',
        );
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);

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

  it('enforces strict serial concurrency=1 even when multiple jobs are enqueued simultaneously', async () => {
    let activeDownloads = 0;
    let maxConcurrentDownloads = 0;

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        activeDownloads += 1;
        maxConcurrentDownloads = Math.max(maxConcurrentDownloads, activeDownloads);
        try {
          const outputBase = extractOutputBase(call.argv);
          await new Promise((resolve) => setTimeout(resolve, 40));
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        } finally {
          activeDownloads -= 1;
        }
      },
    });
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);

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
      revision: 0,
    });

    await app.app.jobStore.add(makeQueuedJob('serial-job-1', 'serJob00001'));
    await app.app.jobStore.add(makeQueuedJob('serial-job-2', 'serJob00002'));
    await app.app.jobStore.add(makeQueuedJob('serial-job-3', 'serJob00003'));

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

    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        downloadStarted.resolve();
        ctx.signal?.addEventListener('abort', () => abortObserved.resolve(), { once: true });
        try {
          await allowDownloadReturn.promise;
          return { exitCode: 1, stdout: '', stderr: 'ERROR: late failure after cancel' };
        } finally {
          downloadFinished.resolve();
        }
      },
    });
    const app = await createTestApp({ fakeYtDlp });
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

      const cancelPromise = fetch(`${app.baseUrl}/api/jobs/${job.id}/cancel`, { method: 'POST' });
      await abortObserved.promise;
      allowDownloadReturn.resolve();

      const cancelRes = await cancelPromise;
      expect(cancelRes.status).toBe(200);

      await downloadFinished.promise;
      await new Promise((resolve) => setImmediate(resolve));
      await app.app.jobStore.flush();
      const latest = await app.app.jobStore.getById(job.id);
      expect(latest?.status).toBe('cancelled');
      expect(latest?.errorMessage).toBeNull();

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
    const port = boundPort(server);

    await expect(
      postDeepSeekJson({
        url: `http://127.0.0.1:${port}/chat/completions`,
        apiKey: 'sk-test',
        payload: { model: 'deepseek-flash', messages: [] },
        timeoutMs: 3000,
      }),
    ).rejects.toThrow();
  });
});
