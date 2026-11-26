// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const RICH_VIDEO_JSON = JSON.stringify({
  id: 'dQw4w9WgXcQ',
  title: 'How Modern Browsers Render Web Pages',
  channel: 'Web Internals',
  thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
  duration: 754,
  language: 'en',
  formats: [
    { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 12_000_000 },
    { format_id: '313', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 2160, fps: 60, filesize: 320_000_000 },
    { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, filesize: 90_000_000 },
    { format_id: '299', ext: 'mp4', vcodec: 'avc1.64002a', acodec: 'none', height: 1080, fps: 60, filesize: 130_000_000 },
    { format_id: '298', ext: 'mp4', vcodec: 'avc1.4d4020', acodec: 'none', height: 720, fps: 60, filesize: 55_000_000 },
  ],
  subtitles: {
    en: [{ ext: 'vtt', name: 'English' }],
    'zh-Hant': [{ ext: 'vtt', name: 'Chinese (Traditional)' }],
  },
  automatic_captions: {
    'en-orig': [{ ext: 'vtt', name: 'English (Original)' }],
    'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    ja: [{ ext: 'vtt', name: 'Japanese' }],
  },
});

const NO_SUBTITLE_VIDEO_JSON = JSON.stringify({
  id: 'jNQXAC9IVRw',
  title: 'Silent Nature Footage',
  channel: 'Nature 4K',
  thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
  duration: 95,
  formats: [
    { format_id: '22', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 720, fps: 30, filesize: 20_000_000 },
  ],
  subtitles: {},
  automatic_captions: {},
});

describe('Workbench video inspect & preview card UI', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('inspects a URL with list=, renders preview card with 1080p default, distinguishes manual/auto tracks, and updates live translation mode hints', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return RICH_VIDEO_JSON;
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(
      urlInput,
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLtest123&index=2',
    );
    await user.click(screen.getByRole('button', { name: '解析' }));

    // Preview card displays thumbnail, title, duration, and stripped playlist notice
    await waitFor(() => {
      expect(screen.getByText('How Modern Browsers Render Web Pages')).toBeInTheDocument();
    });
    const thumb = screen.getByRole('img', {
      name: 'How Modern Browsers Render Web Pages',
    }) as HTMLImageElement;
    expect(thumb.src).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg');
    expect(screen.getAllByText('12:34').length).toBeGreaterThan(0);
    expect(screen.getByText(/已自动忽略.*播放列表/)).toBeInTheDocument();

    // VideoQuality select defaults to 1080p with fps and estimated size
    const qualitySelect = screen.getByLabelText('视频清晰度') as HTMLSelectElement;
    expect(qualitySelect.value).toBe('1080');
    const qualityOptionTexts = Array.from(qualitySelect.options).map((o) => o.textContent ?? '');
    expect(qualityOptionTexts).toHaveLength(3);
    expect(qualityOptionTexts[1]).toContain('1080p');
    expect(qualityOptionTexts[1]).toContain('60fps');
    expect(qualityOptionTexts[1]).toContain('MB');

    // SubtitleTrack select shows manual and auto tracks with clear labels, defaults to manual:en
    const subtitleSelect = screen.getByLabelText('字幕轨道') as HTMLSelectElement;
    expect(subtitleSelect.value).toBe('manual:en');
    const subOptionTexts = Array.from(subtitleSelect.options).map((o) => o.textContent ?? '');
    expect(subOptionTexts.some((t) => t.includes('人工') && t.includes('en'))).toBe(true);
    expect(subOptionTexts.some((t) => t.includes('自动') && t.includes('ja'))).toBe(true);
    expect(subOptionTexts.some((t) => t.includes('不下载字幕'))).toBe(true);

    // Non-Chinese track triggers DeepSeek bilingual .ass translation hint
    const translationHint = screen.getByRole('status', { name: '字幕处理模式提示' });
    expect(translationHint).toHaveTextContent(/DeepSeek.*双语.*\.ass/);

    // Switch to Traditional Chinese manual subtitle -> direct download, skip translation
    await user.selectOptions(subtitleSelect, 'manual:zh-Hant');
    expect(translationHint).toHaveTextContent(/直接下载.*跳过.*翻译/);

    // Switch to Simplified Chinese auto subtitle -> also skips translation
    await user.selectOptions(subtitleSelect, 'auto:zh-Hans');
    expect(translationHint).toHaveTextContent(/直接下载.*跳过.*翻译/);

    // Switch to "不下载字幕" -> video-only hint
    await user.selectOptions(subtitleSelect, 'none');
    expect(translationHint).toHaveTextContent(/仅下载视频/);
  });

  it('defaults subtitle selection to 不下载字幕 when the video has no subtitles and shows Chinese errors for invalid URLs', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return NO_SUBTITLE_VIDEO_JSON;
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    const urlInput = screen.getByLabelText('YouTube 视频链接');

    // First test invalid URL
    await user.type(urlInput, 'https://www.bilibili.com/video/BV1xx411c7mD');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText(/仅支持 YouTube/)).toBeInTheDocument();
    });

    // Then inspect a valid video without subtitles
    await user.clear(urlInput);
    await user.type(urlInput, 'https://youtu.be/jNQXAC9IVRw');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('Silent Nature Footage')).toBeInTheDocument();
    });

    const qualitySelect = screen.getByLabelText('视频清晰度') as HTMLSelectElement;
    expect(qualitySelect.value).toBe('720');

    const subtitleSelect = screen.getByLabelText('字幕轨道') as HTMLSelectElement;
    expect(subtitleSelect.value).toBe('none');
    expect(screen.getByRole('status', { name: '字幕处理模式提示' })).toHaveTextContent(
      /仅下载视频/,
    );
  });
});
