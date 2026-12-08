import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceVideoUrlError } from '../../src/server/sourceVideo.js';
import { YtDlpError } from '../../src/server/ytDlp/index.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';
import { instanceOf, rejection, required } from '../helpers/narrow.js';

const URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

describe('yt-dlp module inspect', () => {
  const harnesses: YtDlpModuleHarness[] = [];
  async function harness(...args: Parameters<typeof createYtDlpModuleHarness>) {
    const h = await createYtDlpModuleHarness(...args);
    harnesses.push(h);
    return h;
  }

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  const okInspect = { inspect: () => ({ json: { id: 'dQw4w9WgXcQ' } }) };

  it('returns the Source Video read from the metadata yt-dlp prints for the URL', async () => {
    const h = await harness({
      inspect: (call) => ({ json: { id: 'dQw4w9WgXcQ', title: `for ${call.url}` } }),
    });

    const video = await h.ytDlp.inspect(URL);

    expect(video).toMatchObject({
      videoId: 'dQw4w9WgXcQ',
      title: `for ${URL}`,
      canonicalUrl: URL,
      originalUrl: URL,
      strippedPlaylist: false,
    });
    expect(h.fake.calls).toHaveLength(1);
    expect(h.fake.calls[0]).toMatchObject({ action: 'inspect', url: URL, cookies: undefined });
    expect(h.fake.calls[0]?.argv.slice(-2)).toEqual(['--', URL]);
  });

  it('rejects a link that is not a single YouTube video before running yt-dlp', async () => {
    const h = await harness(okInspect);

    const error = instanceOf(
      await rejection(h.ytDlp.inspect('https://www.youtube.com/playlist?list=PL123')),
      SourceVideoUrlError,
    );

    expect(error.code).toBe('INVALID_VIDEO_URL');
    expect(error.message).toContain('播放列表');
    expect(h.fake.calls).toHaveLength(0);
  });

  it('hands yt-dlp the Node that runs BiReel to solve JS challenges', async () => {
    const h = await harness(okInspect);

    await h.ytDlp.inspect(URL);

    expect(h.fake.calls[0]?.jsRuntime).toBe('node:/usr/local/bin/node');
    expect(h.fake.calls[0]?.argv).not.toContain('--remote-components');
  });

  it('keeps a Windows Node path with spaces in one --js-runtimes value', async () => {
    const h = await harness(okInspect, { hostPlatform: createFakeHostPlatform('win32') });

    await h.ytDlp.inspect(URL);

    expect(h.fake.calls[0]?.argv.slice(0, 2)).toEqual([
      '--js-runtimes',
      String.raw`node:C:\Program Files\nodejs\node.exe`,
    ]);
  });
});

describe('yt-dlp module inspect: Source Video from the metadata', () => {
  const harnesses: YtDlpModuleHarness[] = [];
  async function inspectMetadata(url: string, json: unknown) {
    const h = await createYtDlpModuleHarness({ inspect: () => ({ json }) });
    harnesses.push(h);
    return h.ytDlp.inspect(url);
  }

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  function videoFormats(heights: number[]) {
    return heights.map((height) => ({ format_id: `v${height}`, vcodec: 'avc1', acodec: 'none', height, fps: 30 }));
  }

  it.each([
    ['the highest Video Quality below 1080p otherwise', [2160, 720, 480], 720],
    ['the lowest Video Quality when every one is above 1080p', [2160, 1440], 1440],
    ['no Video Quality when there are none', [], null],
  ])('defaults to %s', async (_name, heights, expected) => {
    const video = await inspectMetadata(URL, { id: 'dQw4w9WgXcQ', formats: videoFormats(heights) });

    expect(video.defaultQualityHeight).toBe(expected);
  });

  it('marks a Video Quality portrait only when its format is taller than wide', async () => {
    const video = await inspectMetadata(URL, {
      id: 'dQw4w9WgXcQ',
      formats: [
        { format_id: 'unknown', vcodec: 'avc1', acodec: 'none', height: 480, fps: 30 },
        { format_id: 'square', vcodec: 'avc1', acodec: 'none', width: 720, height: 720, fps: 30 },
        { format_id: 'wide', vcodec: 'avc1', acodec: 'none', width: 1920, height: 1080, fps: 30 },
        { format_id: 'tall', vcodec: 'avc1', acodec: 'none', width: 1080, height: 1920, fps: 30 },
      ],
    });

    expect(video.qualities.map((q) => [q.height, q.orientation])).toEqual([
      [1920, 'portrait'],
      [1080, 'landscape'],
      [720, 'landscape'],
      [480, 'landscape'],
    ]);
  });

  it('deduplicates formats by height, ignores audio-only/storyboards, and adds the best audio to the best video yt-dlp lists for each height', async () => {
    const video = await inspectMetadata(URL, {
      id: 'dQw4w9WgXcQ',
      title: 'Deep Dive into TypeScript Compiler',
      uploader: 'Tech Channel',
      thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
      duration: 605,
      formats: [
        { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none', height: 45, format_note: 'storyboard' },
        { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 10_000_000 },
        { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 12_000_000 },
        {
          format_id: '22',
          ext: 'mp4',
          vcodec: 'avc1.64001F',
          acodec: 'mp4a.40.2',
          height: 720,
          fps: 30,
          filesize: 52_428_800,
        },
        {
          format_id: '137',
          ext: 'mp4',
          vcodec: 'avc1.640028',
          acodec: 'none',
          height: 1080,
          fps: 30,
          filesize: 80_000_000,
        },
        { format_id: '248', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 1080, fps: 30, filesize: 70_000_000 },
        {
          format_id: '299',
          ext: 'mp4',
          vcodec: 'avc1.64002a',
          acodec: 'none',
          height: 1080,
          fps: 59.94,
          filesize: 140_000_000,
        },
        {
          format_id: '313',
          ext: 'webm',
          vcodec: 'vp9',
          acodec: 'none',
          height: 2160,
          fps: 60,
          filesize_approx: 400_000_000,
        },
      ],
      subtitles: {},
      automatic_captions: {},
    });

    expect(video.title).toBe('Deep Dive into TypeScript Compiler');
    expect(video.channel).toBe('Tech Channel');
    expect(video.thumbnailUrl).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
    expect(video.durationSeconds).toBe(605);
    expect(video.durationText).toBe('10:05');

    expect(video.qualities.map((q) => q.height)).toEqual([2160, 1080, 720]);
    expect(video.defaultQualityHeight).toBe(1080);

    const q1080 = required(
      video.qualities.find((q) => q.height === 1080),
      '1080p quality',
    );
    expect(q1080.label).toBe('1080p');
    expect(q1080.fps).toBe(60);
    expect(q1080.estimatedSizeBytes).toBe(152_000_000);
    expect(q1080.estimatedSizeText).toMatch(/MB/);

    const q720 = required(
      video.qualities.find((q) => q.height === 720),
      '720p quality',
    );
    expect(q720.estimatedSizeBytes).toBe(64_428_800);
    expect(q720.fps).toBe(30);
  });

  it('estimates a Video Quality from the streams yt-dlp would download, not the highest-bitrate ones', async () => {
    const video = await inspectMetadata(URL, {
      id: 'dQw4w9WgXcQ',
      duration: 600,
      formats: [
        { format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129, filesize: 10_000_000 },
        { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 120, filesize: 9_000_000 },
        {
          format_id: '137',
          vcodec: 'avc1.640028',
          acodec: 'none',
          height: 1080,
          fps: 30,
          tbr: 4000,
          filesize: 300_000_000,
        },
        { format_id: '248', vcodec: 'vp9', acodec: 'none', height: 1080, fps: 30, tbr: 2500, filesize: 190_000_000 },
        {
          format_id: '399',
          vcodec: 'av01.0.08M.08',
          acodec: 'none',
          height: 1080,
          fps: 30,
          tbr: 2000,
          filesize: 150_000_000,
        },
      ],
    });

    const q1080 = required(
      video.qualities.find((q) => q.height === 1080),
      '1080p quality',
    );
    expect(q1080.estimatedSizeBytes).toBe(159_000_000);
  });

  it('combines manual and auto SubtitleOrigin, excludes live_chat, keeps xx-orig over xx, prioritizes manual over auto, and marks Chinese tracks', async () => {
    const video = await inspectMetadata('https://youtu.be/jNQXAC9IVRw', {
      id: 'jNQXAC9IVRw',
      title: 'Me at the zoo',
      duration: 19,
      language: 'en',
      formats: [{ format_id: '18', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 360, fps: 25 }],
      subtitles: {
        live_chat: [{ ext: 'json', url: 'https://example.com/live_chat' }],
        'zh-Hant': [{ ext: 'vtt', name: 'Chinese (Traditional)' }],
        en: [{ ext: 'vtt', name: 'English' }],
        ja: [{ ext: 'vtt', name: 'Japanese' }],
      },
      automatic_captions: {
        af: [{ ext: 'vtt', name: 'Afrikaans' }],
        'en-orig': [{ ext: 'vtt', name: 'English (Original)' }],
        en: [{ ext: 'vtt', name: 'English' }],
        'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
      },
    });

    expect(video.subtitleTracks.some((t) => t.languageCode === 'live_chat')).toBe(false);

    const manualTracks = video.subtitleTracks.filter((t) => t.origin === 'manual');
    const autoTracks = video.subtitleTracks.filter((t) => t.origin === 'auto');
    expect(manualTracks.length).toBe(3);
    expect(autoTracks.map((t) => t.id)).not.toContain('auto:en');
    expect(autoTracks.map((t) => t.id)).toContain('auto:en-orig');
    expect(autoTracks.length).toBe(3);

    const firstAutoIndex = video.subtitleTracks.findIndex((t) => t.origin === 'auto');
    const lastManualIndex = video.subtitleTracks.map((t) => t.origin).lastIndexOf('manual');
    expect(lastManualIndex).toBeLessThan(firstAutoIndex);

    expect(video.defaultSubtitleTrackId).toBe('manual:en');

    expect(video.subtitleTracks.find((t) => t.id === 'manual:zh-Hant')?.isChinese).toBe(true);
    expect(video.subtitleTracks.find((t) => t.id === 'auto:zh-Hans')?.isChinese).toBe(true);
    expect(video.subtitleTracks.find((t) => t.id === 'manual:en')?.isChinese).toBe(false);
  });

  it('defaults to best auto subtitle when no manual subtitles exist, and null when no subtitles exist at all', async () => {
    const autoOnly = await inspectMetadata('https://www.youtube.com/watch?v=jNQXAC9IVRw', {
      id: 'jNQXAC9IVRw',
      title: 'Auto Sub Only Video',
      duration: 120,
      language: 'ja',
      formats: [{ format_id: '137', vcodec: 'avc1', acodec: 'none', height: 1080, fps: 30 }],
      subtitles: {},
      automatic_captions: {
        af: [{ ext: 'vtt', name: 'Afrikaans' }],
        'ja-orig': [{ ext: 'vtt', name: 'Japanese (Original)' }],
        en: [{ ext: 'vtt', name: 'English' }],
      },
    });
    expect(autoOnly.defaultSubtitleTrackId).toBe('auto:ja-orig');

    const noSubs = await inspectMetadata('https://www.youtube.com/watch?v=jNQXAC9IVRw', {
      id: 'jNQXAC9IVRw',
      title: 'No Subtitles Video',
      duration: 3661,
      formats: [{ format_id: '137', vcodec: 'avc1', acodec: 'none', height: 1080, fps: 30 }],
      subtitles: {},
      automatic_captions: {},
    });
    expect(noSubs.subtitleTracks).toEqual([]);
    expect(noSubs.defaultSubtitleTrackId).toBeNull();
    expect(noSubs.durationText).toBe('1:01:01');
  });

  it('fails as unknown with upgrade advice when yt-dlp prints metadata it cannot read, and keeps no Inspection Snapshot', async () => {
    const h = await createYtDlpModuleHarness({
      inspect: () => ({ stdout: '{"id":"dQw4w9WgXcQ",' }),
      download: (_call, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'video' } }),
    });
    harnesses.push(h);

    const error = instanceOf(await rejection(h.ytDlp.inspect(URL)), YtDlpError);
    expect(error.failure.kind).toBe('unknown');
    expect(error.failure.message).toContain('升级 yt-dlp');

    await h.ytDlp.download(
      {
        url: URL,
        qualityHeight: 1080,
        subtitleTrack: null,
        outputDir: path.join(h.settingsStore.dataDir, 'out'),
        baseFileName: 'Clip',
        inspectionSnapshotVideoId: 'dQw4w9WgXcQ',
      },
      { signal: new AbortController().signal, onProgress: () => {} },
    );
    const download = required(
      h.fake.calls.find((call) => call.action === 'download'),
      'download call',
    );
    expect(download.inspectionSnapshotPath).toBeUndefined();
    expect(download.url).toBe(URL);
  });
});
