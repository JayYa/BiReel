import { describe, expect, it } from 'vitest';
import { isChineseSubtitleLanguage, normalizeYouTubeUrl, SourceVideoUrlError } from '../../src/server/sourceVideo.js';

describe('normalizeYouTubeUrl', () => {
  it('accepts standard youtube.com/watch URLs and returns canonical single-video URL', () => {
    const result = normalizeYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
    expect(result).toEqual({
      videoId: 'dQw4w9WgXcQ',
      canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      originalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
      strippedPlaylist: false,
    });
  });

  it('accepts mobile and music youtube watch URLs', () => {
    expect(normalizeYouTubeUrl('https://m.youtube.com/watch?v=jNQXAC9IVRw').videoId).toBe('jNQXAC9IVRw');
    expect(normalizeYouTubeUrl('https://music.youtube.com/watch?v=jNQXAC9IVRw').videoId).toBe('jNQXAC9IVRw');
    expect(normalizeYouTubeUrl('youtube.com/watch?v=jNQXAC9IVRw').canonicalUrl).toBe(
      'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    );
  });

  it('accepts youtu.be short URLs', () => {
    const result = normalizeYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?si=sharetoken123');
    expect(result).toEqual({
      videoId: 'dQw4w9WgXcQ',
      canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      originalUrl: 'https://youtu.be/dQw4w9WgXcQ?si=sharetoken123',
      strippedPlaylist: false,
    });
  });

  it('accepts YouTube Shorts URLs', () => {
    const result = normalizeYouTubeUrl('https://www.youtube.com/shorts/abcDEF123_-?feature=share');
    expect(result).toEqual({
      videoId: 'abcDEF123_-',
      canonicalUrl: 'https://www.youtube.com/watch?v=abcDEF123_-',
      originalUrl: 'https://www.youtube.com/shorts/abcDEF123_-?feature=share',
      strippedPlaylist: false,
    });
  });

  it('strips list= playlist parameters while preserving the single Source Video', () => {
    const watchWithList = normalizeYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890&index=3');
    expect(watchWithList).toEqual({
      videoId: 'dQw4w9WgXcQ',
      canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      originalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890&index=3',
      strippedPlaylist: true,
    });

    const shortWithList = normalizeYouTubeUrl('https://youtu.be/jNQXAC9IVRw?list=RDjNQXAC9IVRw&start_radio=1');
    expect(shortWithList.canonicalUrl).toBe('https://www.youtube.com/watch?v=jNQXAC9IVRw');
    expect(shortWithList.strippedPlaylist).toBe(true);

    const shortsWithList = normalizeYouTubeUrl('https://www.youtube.com/shorts/jNQXAC9IVRw?list=PL999');
    expect(shortsWithList.canonicalUrl).toBe('https://www.youtube.com/watch?v=jNQXAC9IVRw');
    expect(shortsWithList.strippedPlaylist).toBe(true);
  });

  it('rejects empty, malformed, non-YouTube, and pure playlist URLs with clear Chinese messages', () => {
    expect(() => normalizeYouTubeUrl('   ')).toThrow(SourceVideoUrlError);
    expect(() => normalizeYouTubeUrl('   ')).toThrow(/请输入/);

    expect(() => normalizeYouTubeUrl('not a valid url')).toThrow(/格式无效|有效/);

    expect(() => normalizeYouTubeUrl('https://www.bilibili.com/video/BV1xx411c7mD')).toThrow(/仅支持 YouTube/);
    expect(() => normalizeYouTubeUrl('https://evil-youtube.com/watch?v=dQw4w9WgXcQ')).toThrow(/仅支持 YouTube/);

    expect(() => normalizeYouTubeUrl('https://www.youtube.com/playlist?list=PL1234567890')).toThrow(/播放列表/);

    expect(() => normalizeYouTubeUrl('https://www.youtube.com/@SomeChannel')).toThrow(/视频 ID|单个视频/);
    expect(() => normalizeYouTubeUrl('https://www.youtube.com/watch?v=short')).toThrow(/视频 ID|有效/);
  });
});

describe('isChineseSubtitleLanguage', () => {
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
});
