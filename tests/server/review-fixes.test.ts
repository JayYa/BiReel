import { postDownload, inspectJob } from '../helpers/downloadJobs.js';
import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { SourceVideo } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson, required } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { extractOutputBase, waitForCondition } from '../helpers/translationJobs.js';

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
        orientation: 'landscape',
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

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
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
        url: '--exec=calc.exe',
      }),
    });
    expect(flagUrlRes.status).toBe(400);

    const evilHostRes = await fetch(`${app.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://evil.example.com/watch?v=dQw4w9WgXcQ',
      }),
    });
    expect(evilHostRes.status).toBe(400);

    fakeYtDlp.on('inspect', () => ({
      json: {
        id: 'safeUrl0001',
        title: 'Safe',
        subtitles: { '--exec': [{ ext: 'vtt' }] },
        formats: [{ format_id: '137', height: 1080, vcodec: 'avc1', ext: 'mp4' }],
      },
    }));
    const ready = await inspectJob(app.baseUrl, 'https://youtu.be/safeUrl0001?list=PLignored');
    expect(ready.sourceVideo?.subtitleTracks).toEqual([]);
    const start = (subtitleTrackId: string | null) =>
      fetch(app.baseUrl + '/api/jobs/' + ready.id + '/start-download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qualityHeight: 1080, subtitleTrackId }),
      });
    for (const badLang of ['--exec', '-o', 'en;whoami', 'en/../../etc', 'en us']) {
      expect((await start('manual:' + badLang)).status).toBe(400);
    }
    const validRes = await start(null);
    expect(validRes.status).toBe(200);
    const created = await readJson(validRes, isJob);
    expect(created.canonicalUrl).toBe('https://www.youtube.com/watch?v=safeUrl0001');

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${app.baseUrl}/api/jobs`), isJobsListResponse);
      return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
    });

    const { argv } = required(fakeYtDlp.calls[0], 'yt-dlp call');
    expect(argv.slice(-2)).toEqual(['--', 'https://www.youtube.com/watch?v=safeUrl0001']);
    expect(argv.filter((a) => a === '--')).toHaveLength(1);
  });

  it('derives subtitleTrack.isChinese server-side from languageCode regardless of client-supplied boolean', async () => {
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.zh-Hans.vtt`, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n中文字幕\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);

    const spoofedEnRes = await postDownload(app, {
      video: makeSourceVideo({ videoId: 'spoofEn0001' }),
      qualityHeight: 1080,
      subtitleTrack: {
        id: 'manual:en',
        languageCode: 'en',
        languageName: '英语 (en)',
        origin: 'manual',
        isChinese: true,
      },
    });
    expect(spoofedEnRes.status).toBe(400);
    const spoofedErr = await readJson(spoofedEnRes, isApiErrorResponse);
    expect(spoofedErr.code).toBe('MISSING_DEEPSEEK_API_KEY');

    const spoofedZhRes = await postDownload(app, {
      video: makeSourceVideo({ videoId: 'spoofZh0002', title: 'Chinese Spoof Test' }),
      qualityHeight: 1080,
      subtitleTrack: {
        id: 'manual:zh-Hans',
        languageCode: 'zh-Hans',
        languageName: '简体中文 (zh-Hans)',
        origin: 'manual',
        isChinese: false,
      },
    });
    expect(spoofedZhRes.status).toBe(200);
    const createdZh = await readJson(spoofedZhRes, isJob);
    expect(createdZh.subtitleTrack?.isChinese).toBe(true);

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${app.baseUrl}/api/jobs`), isJobsListResponse);
      return list.jobs.find((j) => j.id === createdZh.id)?.status === 'completed';
    });
  });
});
