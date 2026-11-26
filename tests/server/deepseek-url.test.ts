import { describe, expect, it } from 'vitest';
import { normalizeDeepSeekCompletionsUrl } from '../../src/server/deepseek.js';
import { parseFfmpegVersion, parseYtDlpVersion } from '../../src/server/hostAdapter.js';
import { maskApiKey } from '../../src/server/settingsStore.js';

describe('pure helpers', () => {
  it('normalizes DeepSeek Base URLs with or without /v1 or trailing slashes', () => {
    expect(normalizeDeepSeekCompletionsUrl('https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/chat/completions',
    );
    expect(normalizeDeepSeekCompletionsUrl('https://api.deepseek.com/')).toBe(
      'https://api.deepseek.com/chat/completions',
    );
    expect(normalizeDeepSeekCompletionsUrl('https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(normalizeDeepSeekCompletionsUrl('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(normalizeDeepSeekCompletionsUrl('https://relay.example.com/v1/chat/completions')).toBe(
      'https://relay.example.com/v1/chat/completions',
    );
  });

  it('parses yt-dlp and ffmpeg version strings cleanly', () => {
    expect(parseYtDlpVersion('2026.08.19\r\n')).toBe('2026.08.19');
    expect(
      parseFfmpegVersion('ffmpeg version 7.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2025\n'),
    ).toBe('7.1.1-essentials_build-www.gyan.dev');
  });

  it('masks API keys safely for UI display', () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('sk-1234')).toBe('sk****');
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-1****abcd');
  });
});
