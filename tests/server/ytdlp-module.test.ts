import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { YtDlpError, type YtDlpProgress } from '../../src/server/ytDlp/index.js';
import { instanceOf, rejection } from '../helpers/narrow.js';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';

const VIDEO_ID = 'dQw4w9WgXcQ';
const VIDEO_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

function sampleMetadata() {
  return {
    id: VIDEO_ID,
    title: 'Portrait Demo',
    uploader: 'BiReel Studio',
    duration: 95,
    thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    formats: [
      { format_id: 'v1080', vcodec: 'avc1.640028', acodec: 'none', width: 1080, height: 1920, filesize: 12_000_000 },
      { format_id: 'a1', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 1_500_000 },
    ],
    subtitles: {
      en: [{ ext: 'vtt', url: 'https://www.youtube.com/api/timedtext?lang=en' }],
    },
    automatic_captions: {
      ja: [{ ext: 'vtt', url: 'https://www.youtube.com/api/timedtext?lang=ja' }],
      fr: [{ ext: 'vtt', url: 'https://www.youtube.com/api/timedtext?lang=en&tlang=fr' }],
    },
  };
}

describe('yt-dlp module inspect and download', () => {
  const harnesses: YtDlpModuleHarness[] = [];

  async function harness(...args: Parameters<typeof createYtDlpModuleHarness>) {
    const h = await createYtDlpModuleHarness(...args);
    harnesses.push(h);
    return h;
  }

  async function outputDirOf(h: YtDlpModuleHarness) {
    const dir = path.join(h.dataDir, 'output');
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('parses Video Quality, portrait Video Orientation and non-translated Subtitle Tracks', async () => {
    const h = await harness({
      inspect: () => ({ json: sampleMetadata() }),
    });

    const video = await h.ytDlp.inspect(VIDEO_URL);

    expect(video.videoId).toBe(VIDEO_ID);
    expect(video.qualities).toHaveLength(1);
    expect(video.qualities[0]).toMatchObject({
      height: 1920,
      orientation: 'portrait',
      estimatedSizeBytes: 13_500_000,
    });
    expect(video.subtitleTracks.map((track) => ({ lang: track.languageCode, origin: track.origin }))).toEqual([
      { lang: 'en', origin: 'manual' },
      { lang: 'ja', origin: 'auto' },
    ]);
  });

  it('rejects unreadable inspection JSON with a classified YtDlpError', async () => {
    const h = await harness({
      inspect: () => ({ stdout: 'not-json' }),
    });

    const err = instanceOf(await rejection(h.ytDlp.inspect(VIDEO_URL)), YtDlpError);
    expect(err.failure.kind).toBe('unknown');
    expect(err.failure.message.length).toBeGreaterThan(0);
  });

  it('downloads directly from a saved Inspection Snapshot without falling back to the URL when it succeeds', async () => {
    const h = await harness({
      inspect: () => ({ json: sampleMetadata() }),
      download: () => ({
        exitCode: 0,
        lines: [{ stream: 'stdout', text: '[download] 100% of 10.00MiB in 00:01' }],
      }),
    });
    const outputDir = await outputDirOf(h);

    await h.ytDlp.inspect(VIDEO_URL);
    await h.ytDlp.download(
      {
        url: VIDEO_URL,
        qualityHeight: 1920,
        subtitleTrack: null,
        outputDir,
        baseFileName: 'Portrait Demo',
        inspectionSnapshotVideoId: VIDEO_ID,
      },
      { signal: new AbortController().signal, onProgress: () => {} },
    );

    const downloadCalls = h.fake.calls.filter((call) => call.action === 'download');
    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0]?.inspectionSnapshotPath).toContain(VIDEO_ID);
    expect(downloadCalls[0]).toMatchObject({
      url: undefined,
      mergeOutputFormat: 'mp4/mkv',
    });
  });

  it('falls back to URL when Inspection Snapshot download fails, then retries mkv on mp4 muxer incompatibility', async () => {
    let downloadAttempt = 0;
    const h = await harness({
      inspect: () => ({ json: sampleMetadata() }),
      download: () => {
        downloadAttempt += 1;
        if (downloadAttempt === 1) {
          return { exitCode: 1, stderr: 'HTTP Error 403: Forbidden\n' };
        }
        if (downloadAttempt === 2) {
          return { exitCode: 1, stderr: 'ERROR: could not write header for output file\n' };
        }
        return {
          exitCode: 0,
          lines: [
            { stream: 'stdout', text: '[download]  42.5% of 10.00MiB at 2.50MiB/s ETA 00:03' },
            { stream: 'stdout', text: '[download] 100% of 10.00MiB in 00:04' },
          ],
        };
      },
    });
    const outputDir = await outputDirOf(h);

    await h.ytDlp.inspect(VIDEO_URL);

    const progress: YtDlpProgress[] = [];
    await h.ytDlp.download(
      {
        url: VIDEO_URL,
        qualityHeight: 1920,
        subtitleTrack: null,
        outputDir,
        baseFileName: 'Portrait Demo',
        inspectionSnapshotVideoId: VIDEO_ID,
      },
      { signal: new AbortController().signal, onProgress: (entry) => progress.push(entry) },
    );

    const downloadCalls = h.fake.calls.filter((call) => call.action === 'download');
    expect(downloadCalls).toHaveLength(3);
    expect(downloadCalls[0]?.inspectionSnapshotPath).toContain(VIDEO_ID);
    expect(downloadCalls[0]).toMatchObject({
      url: undefined,
      mergeOutputFormat: 'mp4/mkv',
    });
    expect(downloadCalls[1]).toMatchObject({
      inspectionSnapshotPath: undefined,
      url: VIDEO_URL,
      mergeOutputFormat: 'mp4/mkv',
    });
    expect(downloadCalls[2]).toMatchObject({
      inspectionSnapshotPath: undefined,
      url: VIDEO_URL,
      mergeOutputFormat: 'mkv',
    });
    expect(progress).toEqual([
      { percent: 42.5, totalSizeText: '10.00MiB', speedText: '2.50MiB/s', etaText: '00:03' },
      { percent: 100, totalSizeText: '10.00MiB' },
    ]);
  });

  it('fails with synced_cookies_missing when extension Cookie Source has no Synced Cookies', async () => {
    const h = await harness();
    h.useCookieSource({ mode: 'extension', cookiesFile: null });

    const err = instanceOf(await rejection(h.ytDlp.inspect(VIDEO_URL)), YtDlpError);
    expect(err.failure.kind).toBe('synced_cookies_missing');
  });
});
