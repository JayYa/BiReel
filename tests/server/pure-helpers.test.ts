import { describe, expect, it } from 'vitest';
import { parseFfmpegVersion, parseYtDlpVersion } from '../../src/server/hostAdapter.js';
import { maskApiKey } from '../../src/server/settingsStore.js';

describe('pure helpers', () => {
  it('parses yt-dlp and ffmpeg version strings cleanly', () => {
    expect(parseYtDlpVersion('2026.08.19\r\n')).toBe('2026.08.19');
    expect(parseFfmpegVersion('ffmpeg version 7.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2025\n')).toBe(
      '7.1.1-essentials_build-www.gyan.dev',
    );
  });

  it('masks API keys safely for UI display', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('sk-1234')).toBe('sk****');
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-1****abcd');
  });
});
