import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse } from '../../src/shared/payloadGuards.js';
import type { SourceVideo } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const SAMPLE_YTDLP_JSON = JSON.stringify({
  id: 'dQw4w9WgXcQ',
  title: 'Understanding Distributed Systems',
  channel: 'Systems Lab',
  thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  duration: 754,
  language: 'en',
  formats: [
    { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 15_000_000 },
    {
      format_id: '137',
      ext: 'mp4',
      vcodec: 'avc1.640028',
      acodec: 'none',
      height: 1080,
      fps: 30,
      filesize: 100_000_000,
    },
    {
      format_id: '299',
      ext: 'mp4',
      vcodec: 'avc1.64002a',
      acodec: 'none',
      height: 1080,
      fps: 60,
      filesize: 140_000_000,
    },
    { format_id: '298', ext: 'mp4', vcodec: 'avc1.4d4020', acodec: 'none', height: 720, fps: 60, filesize: 60_000_000 },
  ],
  subtitles: {
    en: [{ ext: 'vtt', name: 'English' }],
    'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    'zh-Hant': [{ ext: 'vtt', name: 'Chinese (Traditional)' }],
    'zh-CN': [{ ext: 'vtt', name: 'Chinese (China)' }],
    'zh-TW': [{ ext: 'vtt', name: 'Chinese (Taiwan)' }],
    'zh-HK': [{ ext: 'vtt', name: 'Chinese (Hong Kong)' }],
    zh: [{ ext: 'vtt', name: 'Chinese' }],
    zh_Hans: [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    'en-US': [{ ext: 'vtt', name: 'English (United States)' }],
    zhx: [{ ext: 'vtt', name: 'zhx' }],
  },
  automatic_captions: {
    'en-orig': [{ ext: 'vtt', name: 'English (Original)' }],
    ja: [{ ext: 'vtt', name: 'Japanese' }],
  },
});

function isSourceVideo(value: unknown): value is SourceVideo {
  return (
    typeof value === 'object' &&
    value !== null &&
    'videoId' in value &&
    'subtitleTracks' in value &&
    Array.isArray(value.subtitleTracks)
  );
}

function postInspect(app: TestAppHarness, url: string): Promise<Response> {
  return fetch(`${app.baseUrl}/api/videos/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
}

async function readSourceVideo(res: Response): Promise<SourceVideo> {
  const body: unknown = await res.json();
  if (!isSourceVideo(body)) {
    throw new Error(`expected a SourceVideo response, got ${JSON.stringify(body)}`);
  }
  return body;
}

describe('POST /api/videos/inspect', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('normalizes URL, strips list= playlist semantics, and returns deduplicated VideoQuality and SubtitleTrack list', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await postInspect(app, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123&index=4');

    expect(res.status).toBe(200);
    const video = await readSourceVideo(res);

    expect(ytDlp.calls).toHaveLength(1);
    expect(ytDlp.calls[0]).toMatchObject({
      action: 'inspect',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      cookies: undefined,
    });

    expect(video.videoId).toBe('dQw4w9WgXcQ');
    expect(video.strippedPlaylist).toBe(true);
    expect(video.title).toBe('Understanding Distributed Systems');
    expect(video.durationText).toBe('12:34');
    expect(video.qualities.map((q) => q.height)).toEqual([1080, 720]);
    expect(video.defaultQualityHeight).toBe(1080);
    expect(video.defaultSubtitleTrackId).toBe('manual:en');
    expect(video.subtitleTracks.find((t) => t.id === 'manual:zh-Hans')?.isChinese).toBe(true);
    expect(video.subtitleTracks.find((t) => t.id === 'auto:ja')?.origin).toBe('auto');
  });

  it('inspects every accepted YouTube URL form as its canonical watch URL, dropping playlist and tracking parameters', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);
    const urls = [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
      'https://m.youtube.com/watch?v=jNQXAC9IVRw',
      'https://music.youtube.com/watch?v=jNQXAC9IVRw',
      'youtube.com/watch?v=jNQXAC9IVRw',
      'https://youtu.be/dQw4w9WgXcQ?si=sharetoken123',
      'https://www.youtube.com/shorts/abcDEF123_-?feature=share',
      'https://youtu.be/jNQXAC9IVRw?list=RDjNQXAC9IVRw&start_radio=1',
      'https://www.youtube.com/shorts/jNQXAC9IVRw?list=PL999',
    ];

    const inspected: Record<string, unknown> = {};
    for (const url of urls) {
      const callsBefore = ytDlp.calls.length;
      const res = await postInspect(app, url);
      const body: unknown = await res.json();
      inspected[url] = isSourceVideo(body)
        ? {
            status: res.status,
            canonicalUrl: body.canonicalUrl,
            keepsOriginalUrl: body.originalUrl === url,
            strippedPlaylist: body.strippedPlaylist,
            ytDlpUrl: ytDlp.calls[callsBefore]?.url,
          }
        : { status: res.status, body };
    }

    const watch = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;
    const expected = (videoId: string, strippedPlaylist: boolean) => ({
      status: 200,
      canonicalUrl: watch(videoId),
      keepsOriginalUrl: true,
      strippedPlaylist,
      ytDlpUrl: watch(videoId),
    });
    expect(inspected).toEqual({
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s': expected('dQw4w9WgXcQ', false),
      'https://m.youtube.com/watch?v=jNQXAC9IVRw': expected('jNQXAC9IVRw', false),
      'https://music.youtube.com/watch?v=jNQXAC9IVRw': expected('jNQXAC9IVRw', false),
      'youtube.com/watch?v=jNQXAC9IVRw': expected('jNQXAC9IVRw', false),
      'https://youtu.be/dQw4w9WgXcQ?si=sharetoken123': expected('dQw4w9WgXcQ', false),
      'https://www.youtube.com/shorts/abcDEF123_-?feature=share': expected('abcDEF123_-', false),
      'https://youtu.be/jNQXAC9IVRw?list=RDjNQXAC9IVRw&start_radio=1': expected('jNQXAC9IVRw', true),
      'https://www.youtube.com/shorts/jNQXAC9IVRw?list=PL999': expected('jNQXAC9IVRw', true),
    });
  });

  it('marks zh, zh-Hans, zh-Hant and the zh-CN/TW/HK region tracks as Chinese Subtitle Tracks, but not en-US or zhx', async () => {
    const app = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) }),
    });
    harnesses.push(app);

    const video = await readSourceVideo(await postInspect(app, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'));

    expect(Object.fromEntries(video.subtitleTracks.map((t) => [t.id, t.isChinese]))).toEqual({
      'manual:en': false,
      'manual:zh-Hans': true,
      'manual:zh-Hant': true,
      'manual:zh-CN': true,
      'manual:zh-TW': true,
      'manual:zh-HK': true,
      'manual:zh': true,
      'manual:zh_Hans': true,
      'manual:en-US': false,
      'manual:zhx': false,
      'auto:en-orig': false,
      'auto:ja': false,
    });
  });

  it('inspects with the saved Firefox Cookie Source and custom yt-dlp path', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        binaries: { ytDlpPath: 'C:\\Tools\\yt-dlp.exe' },
        cookieSource: { mode: 'browser', browser: 'firefox' },
      }),
    });

    const browserRes = await postInspect(app, 'https://youtu.be/dQw4w9WgXcQ');
    expect(browserRes.status).toBe(200);
    expect(await browserRes.json()).toMatchObject({ title: 'Understanding Distributed Systems' });
    expect(ytDlp.calls).toHaveLength(1);
    expect(ytDlp.calls[0]).toMatchObject({
      action: 'inspect',
      command: 'C:\\Tools\\yt-dlp.exe',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      cookies: { kind: 'browser', browser: 'firefox' },
      jsRuntime: 'node:/usr/local/bin/node',
    });
  });

  it('returns 400 with Chinese error for invalid or non-YouTube URLs without invoking yt-dlp', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await postInspect(app, 'https://vimeo.com/123456789');

    expect(res.status).toBe(400);
    const body = await readJson(res, isApiErrorResponse);
    expect(body.error).toMatch(/仅支持 YouTube/);
    expect(body.failure).toBeUndefined();
    expect(ytDlp.calls).toHaveLength(0);

    const rejections: Record<string, unknown> = {};
    for (const url of [
      '   ',
      'not a valid url',
      'https://www.bilibili.com/video/BV1xx411c7mD',
      'https://evil-youtube.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/playlist?list=PL1234567890',
      'https://www.youtube.com/@SomeChannel',
      'https://www.youtube.com/watch?v=short',
    ]) {
      const rejected = await postInspect(app, url);
      rejections[url] = { status: rejected.status, error: (await readJson(rejected, isApiErrorResponse)).error };
    }
    const rejectedWith = (pattern: RegExp): { status: number; error: unknown } => ({
      status: 400,
      error: expect.stringMatching(pattern),
    });
    expect(rejections).toEqual({
      '   ': rejectedWith(/请输入/),
      'not a valid url': rejectedWith(/格式无效/),
      'https://www.bilibili.com/video/BV1xx411c7mD': rejectedWith(/仅支持 YouTube/),
      'https://evil-youtube.com/watch?v=dQw4w9WgXcQ': rejectedWith(/仅支持 YouTube/),
      'https://www.youtube.com/playlist?list=PL1234567890': rejectedWith(/播放列表/),
      'https://www.youtube.com/@SomeChannel': rejectedWith(/视频 ID/),
      'https://www.youtube.com/watch?v=short': rejectedWith(/视频 ID/),
    });
    expect(ytDlp.calls).toHaveLength(0);
  });

  it('returns 502 with the structured failure when yt-dlp hits a YouTube bot check', async () => {
    const ytDlp = createFakeYtDlp({
      inspect: () => ({
        stderr:
          "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.\n",
        exitCode: 1,
      }),
    });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await postInspect(app, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    expect(res.status).toBe(502);
    const body = await readJson(res, isApiErrorResponse);
    expect(body.code).toBe('YT_DLP_FAILURE');
    expect(body.failure).toMatchObject({ kind: 'login_required' });
    expect(body.failure?.hint).toContain('将 Cookie Source 设为「扩展同步」');
    expect(body.error).toBe(`${body.failure?.message}${body.failure?.hint}`);
    expect(body.failure?.detail).toContain('Sign in to confirm');
  });

  it('serves POST /api/inspect (Spec path) identically to POST /api/videos/inspect', async () => {
    const sampleJson = JSON.stringify({
      id: 'dQw4w9WgXcQ',
      title: 'Inspect Alias Test',
      duration: 60,
      formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080 }],
    });

    const app = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: sampleJson }) }),
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      videoId: 'dQw4w9WgXcQ',
      title: 'Inspect Alias Test',
    });
  });

  it('lists only Subtitle Tracks that really exist: drops tlang machine translations and keeps xx-orig over xx', async () => {
    const timedtext = (params: string) =>
      `https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&ei=abc&caps=asr&opi=112496729&xoaf=5&hl=en&ip=0.0.0.0&ipbits=0&expire=1764700000&sparams=ip%2Cipbits%2Cexpire%2Cv%2Cei%2Ccaps%2Copi%2Cxoaf&signature=ABC123&key=yt8&${params}&fmt=vtt`;
    const ytDlp = createFakeYtDlp({
      inspect: () => ({
        json: {
          id: 'dQw4w9WgXcQ',
          title: 'Real-shaped subtitles',
          duration: 60,
          language: 'en',
          formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080 }],
          subtitles: {
            en: [{ ext: 'vtt', name: 'English', url: timedtext('lang=en&name=English') }],
            'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)', url: timedtext('lang=zh-Hans') }],
            'en-fr': [{ ext: 'vtt', name: 'English - French', url: timedtext('lang=en&name=English&tlang=fr') }],
          },
          automatic_captions: {
            'en-orig': [{ ext: 'vtt', name: 'English (Original)', url: timedtext('kind=asr&lang=en') }],
            en: [{ ext: 'vtt', name: 'English', url: timedtext('kind=asr&lang=en') }],
            'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)', url: timedtext('kind=asr&lang=en&tlang=zh-Hans') }],
            'zh-Hant': [
              { ext: 'vtt', name: 'Chinese (Traditional)', url: timedtext('kind=asr&lang=en&tlang=zh-Hant') },
            ],
            ja: [{ ext: 'vtt', name: 'Japanese', url: timedtext('kind=asr&lang=en&tlang=ja') }],
          },
        },
      }),
    });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await postInspect(app, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    expect(res.status).toBe(200);
    const video = await readSourceVideo(res);
    expect(video.subtitleTracks.map((t) => t.id)).toEqual(['manual:en', 'manual:zh-Hans', 'auto:en-orig']);
    expect(video.subtitleTracks.find((t) => t.id === 'manual:zh-Hans')).toMatchObject({
      origin: 'manual',
      isChinese: true,
    });
    expect(video.defaultSubtitleTrackId).toBe('manual:en');
  });

  it('defaults to the xx-orig track when a video has only automatic captions', async () => {
    const ytDlp = createFakeYtDlp({
      inspect: () => ({
        json: {
          id: 'dQw4w9WgXcQ',
          title: 'Auto captions only',
          duration: 60,
          language: 'ja',
          formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080 }],
          subtitles: {},
          automatic_captions: {
            ja: [
              {
                ext: 'vtt',
                name: 'Japanese',
                url: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&kind=asr&lang=ja&fmt=vtt',
              },
            ],
            'ja-orig': [
              {
                ext: 'vtt',
                name: 'Japanese (Original)',
                url: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&kind=asr&lang=ja&fmt=vtt',
              },
            ],
            en: [
              {
                ext: 'vtt',
                name: 'English',
                url: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&kind=asr&lang=ja&tlang=en&fmt=vtt',
              },
            ],
          },
        },
      }),
    });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await postInspect(app, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    const video = await readSourceVideo(res);
    expect(video.subtitleTracks.map((t) => t.id)).toEqual(['auto:ja-orig']);
    expect(video.defaultSubtitleTrackId).toBe('auto:ja-orig');
  });
});
