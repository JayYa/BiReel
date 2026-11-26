import { describe, expect, it } from 'vitest';
import {
  isChineseSubtitleLanguage,
  normalizeYouTubeUrl,
  parseYtDlpMetadata,
  selectDefaultQualityHeight,
} from '../../src/server/videoInspector.js';

describe('VideoQuality deduplication and 1080p default/fallback', () => {
  it('selects 1080p when available, falls back to highest <=1080p, or lowest available if only higher exists', () => {
    expect(
      selectDefaultQualityHeight([
        { height: 2160, label: '2160p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
        { height: 1440, label: '1440p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
        { height: 1080, label: '1080p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
        { height: 720, label: '720p', fps: 30, estimatedSizeBytes: null, estimatedSizeText: null },
      ]),
    ).toBe(1080);

    expect(
      selectDefaultQualityHeight([
        { height: 2160, label: '2160p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
        { height: 720, label: '720p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
        { height: 480, label: '480p', fps: 30, estimatedSizeBytes: null, estimatedSizeText: null },
      ]),
    ).toBe(720);

    expect(
      selectDefaultQualityHeight([
        { height: 2160, label: '2160p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
        { height: 1440, label: '1440p', fps: 60, estimatedSizeBytes: null, estimatedSizeText: null },
      ]),
    ).toBe(1440);

    expect(selectDefaultQualityHeight([])).toBeNull();
  });

  it('deduplicates formats by height, ignores audio-only/storyboards, combines DASH video + best audio estimated size, and picks highest fps', () => {
    const normalized = normalizeYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    const rawJson = JSON.stringify({
      id: 'dQw4w9WgXcQ',
      title: 'Deep Dive into TypeScript Compiler',
      uploader: 'Tech Channel',
      thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
      duration: 605,
      formats: [
        { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none', height: 45, format_note: 'storyboard' },
        { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 10_000_000 },
        { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 12_000_000 },
        { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, filesize: 80_000_000 },
        { format_id: '299', ext: 'mp4', vcodec: 'avc1.64002a', acodec: 'none', height: 1080, fps: 59.94, filesize: 140_000_000 },
        { format_id: '248', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 1080, fps: 30, filesize: 70_000_000 },
        { format_id: '22', ext: 'mp4', vcodec: 'avc1.64001F', acodec: 'mp4a.40.2', height: 720, fps: 30, filesize: 52_428_800 },
        { format_id: '313', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 2160, fps: 60, filesize_approx: 400_000_000 },
      ],
      subtitles: {},
      automatic_captions: {},
    });

    const video = parseYtDlpMetadata(rawJson, normalized);

    expect(video.title).toBe('Deep Dive into TypeScript Compiler');
    expect(video.channel).toBe('Tech Channel');
    expect(video.thumbnailUrl).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
    expect(video.durationSeconds).toBe(605);
    expect(video.durationText).toBe('10:05');

    expect(video.qualities.map((q) => q.height)).toEqual([2160, 1080, 720]);
    expect(video.defaultQualityHeight).toBe(1080);

    const q1080 = video.qualities.find((q) => q.height === 1080)!;
    expect(q1080.label).toBe('1080p');
    expect(q1080.fps).toBe(60);
    // 140_000_000 (video-only) + 12_000_000 (best audio)
    expect(q1080.estimatedSizeBytes).toBe(152_000_000);
    expect(q1080.estimatedSizeText).toMatch(/MB/);

    const q720 = video.qualities.find((q) => q.height === 720)!;
    // Already muxed (has acodec), so does not double-add audio size
    expect(q720.estimatedSizeBytes).toBe(52_428_800);
    expect(q720.fps).toBe(30);
  });
});

describe('SubtitleTrack extraction, Chinese detection, and origin prioritization', () => {
  it('detects Simplified and Traditional Chinese language codes accurately', () => {
    expect(isChineseSubtitleLanguage('zh')).toBe(true);
    expect(isChineseSubtitleLanguage('zh-Hans')).toBe(true);
    expect(isChineseSubtitleLanguage('zh-Hant')).toBe(true);
    expect(isChineseSubtitleLanguage('zh-CN')).toBe(true);
    expect(isChineseSubtitleLanguage('zh-TW')).toBe(true);
    expect(isChineseSubtitleLanguage('zh-HK')).toBe(true);
    expect(isChineseSubtitleLanguage('zh_Hans')).toBe(true);
    expect(isChineseSubtitleLanguage('en')).toBe(false);
    expect(isChineseSubtitleLanguage('en-US')).toBe(false);
    expect(isChineseSubtitleLanguage('ja')).toBe(false);
    expect(isChineseSubtitleLanguage('zhx')).toBe(false);
  });

  it('combines manual and auto SubtitleOrigin, excludes live_chat, prioritizes manual over auto, and marks Chinese tracks', () => {
    const normalized = normalizeYouTubeUrl('https://youtu.be/jNQXAC9IVRw');
    const rawJson = JSON.stringify({
      id: 'jNQXAC9IVRw',
      title: 'Me at the zoo',
      duration: 19,
      language: 'en',
      formats: [
        { format_id: '18', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 360, fps: 25 },
      ],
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

    const video = parseYtDlpMetadata(rawJson, normalized);

    expect(video.subtitleTracks.some((t) => t.languageCode === 'live_chat')).toBe(false);

    const manualTracks = video.subtitleTracks.filter((t) => t.origin === 'manual');
    const autoTracks = video.subtitleTracks.filter((t) => t.origin === 'auto');
    expect(manualTracks.length).toBe(3);
    expect(autoTracks.length).toBe(4);

    // Every manual track appears before every auto track
    const firstAutoIndex = video.subtitleTracks.findIndex((t) => t.origin === 'auto');
    const lastManualIndex = video.subtitleTracks
      .map((t) => t.origin)
      .lastIndexOf('manual');
    expect(lastManualIndex).toBeLessThan(firstAutoIndex);

    // Default recommended subtitle is manual English (matches video language)
    expect(video.defaultSubtitleTrackId).toBe('manual:en');

    const zhHant = video.subtitleTracks.find((t) => t.id === 'manual:zh-Hant')!;
    expect(zhHant.isChinese).toBe(true);
    const zhHans = video.subtitleTracks.find((t) => t.id === 'auto:zh-Hans')!;
    expect(zhHans.isChinese).toBe(true);
    const enManual = video.subtitleTracks.find((t) => t.id === 'manual:en')!;
    expect(enManual.isChinese).toBe(false);
  });

  it('defaults to best auto subtitle when no manual subtitles exist, and null when no subtitles exist at all', () => {
    const normalized = normalizeYouTubeUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw');

    const autoOnly = parseYtDlpMetadata(
      JSON.stringify({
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
      }),
      normalized,
    );
    expect(autoOnly.defaultSubtitleTrackId).toBe('auto:ja-orig');

    const noSubs = parseYtDlpMetadata(
      JSON.stringify({
        id: 'jNQXAC9IVRw',
        title: 'No Subtitles Video',
        duration: 3661,
        formats: [{ format_id: '137', vcodec: 'avc1', acodec: 'none', height: 1080, fps: 30 }],
        subtitles: {},
        automatic_captions: {},
      }),
      normalized,
    );
    expect(noSubs.subtitleTracks).toEqual([]);
    expect(noSubs.defaultSubtitleTrackId).toBeNull();
    expect(noSubs.durationText).toBe('1:01:01');
  });
});
