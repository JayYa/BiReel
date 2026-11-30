import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, SourceVideo } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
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
    { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, filesize: 100_000_000 },
    { format_id: '299', ext: 'mp4', vcodec: 'avc1.64002a', acodec: 'none', height: 1080, fps: 60, filesize: 140_000_000 },
    { format_id: '298', ext: 'mp4', vcodec: 'avc1.4d4020', acodec: 'none', height: 720, fps: 60, filesize: 60_000_000 },
  ],
  subtitles: {
    en: [{ ext: 'vtt', name: 'English' }],
    'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
  },
  automatic_captions: {
    'en-orig': [{ ext: 'vtt', name: 'English (Original)' }],
    ja: [{ ext: 'vtt', name: 'Japanese' }],
  },
});

describe('POST /api/videos/inspect', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('normalizes URL, strips list= playlist semantics, and returns deduplicated VideoQuality and SubtitleTrack list', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc123&index=4',
      }),
    });

    expect(res.status).toBe(200);
    const video = (await res.json()) as SourceVideo;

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

    const browserRes = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
    });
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

  it('passes the Synced Cookies file to yt-dlp when the Cookie Source is the extension', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);
    await app.app.settingsStore.syncedCookies.save([
      {
        domain: '.youtube.com',
        path: '/',
        name: 'SID',
        value: 'synced-sid-value',
        secure: true,
        httpOnly: true,
      },
    ]);
    await app.app.settingsStore.update({ cookieSource: { mode: 'extension' } });

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://youtu.be/dQw4w9WgXcQ' }),
    });

    expect(res.status).toBe(200);
    expect(ytDlp.calls[0]).toMatchObject({
      action: 'inspect',
      cookies: { kind: 'file', path: app.app.settingsStore.syncedCookies.filePath },
    });
    const cookies = ytDlp.calls[0]?.cookies;
    expect(cookies?.kind === 'file' && cookies.content).toContain('synced-sid-value');
  });

  it('returns 400 with Chinese error for invalid or non-YouTube URLs without invoking yt-dlp', async () => {
    const ytDlp = createFakeYtDlp({ inspect: () => ({ json: JSON.parse(SAMPLE_YTDLP_JSON) }) });
    const app = await createTestApp({ fakeYtDlp: ytDlp });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://vimeo.com/123456789' }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as ApiErrorResponse;
    expect(body.error).toMatch(/仅支持 YouTube/);
    expect(body.failure).toBeUndefined();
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

    const res = await fetch(`${app.baseUrl}/api/videos/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }),
    });

    expect(res.status).toBe(502);
    const body = (await res.json()) as ApiErrorResponse;
    expect(body.code).toBeUndefined();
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
});
