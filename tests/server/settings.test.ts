import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type PublicSettings,
} from '../../src/shared/types.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('GET/PUT /api/settings and restart persistence', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('returns sensible defaults including deepseek-flash and none CookieSource before any save', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings`);
    expect(res.status).toBe(200);
    const settings = (await res.json()) as PublicSettings;

    expect(settings.defaultDownloadDir).toBe(app.defaultDownloadDir);
    expect(settings.dataDir).toBe(app.dataDir);
    expect(settings.deepseek.hasApiKey).toBe(false);
    expect(settings.deepseek.apiKeyMasked).toBe('');
    expect(settings.deepseek.baseUrl).toBe(DEFAULT_DEEPSEEK_BASE_URL);
    expect(settings.deepseek.model).toBe(DEFAULT_DEEPSEEK_MODEL);
    expect(settings.binaries.ytDlpPath).toBe('');
    expect(settings.binaries.ffmpegPath).toBe('');
    expect(settings.cookieSource).toEqual({ mode: 'none' });
  });

  it('persists settings to isolated dataDir, masks API key in responses, and restores after server restart', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const secretKey = 'sk-1234567890abcdef9876';
    const customDownloadDir = path.join(app.dataDir, 'custom-videos');

    const putRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultDownloadDir: customDownloadDir,
        deepseek: {
          apiKey: secretKey,
          baseUrl: 'https://relay.example.com/v1',
          model: 'deepseek-chat',
        },
        binaries: {
          ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
          ffmpegPath: 'D:\\Bin\\ffmpeg.exe',
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const updatedText = await putRes.text();
    expect(updatedText).not.toContain(secretKey);

    const updated = JSON.parse(updatedText) as PublicSettings;
    expect(updated.defaultDownloadDir).toBe(customDownloadDir);
    expect(updated.deepseek.hasApiKey).toBe(true);
    expect(updated.deepseek.apiKeyMasked).toBe('sk-1****9876');
    expect(updated.deepseek.baseUrl).toBe('https://relay.example.com/v1');
    expect(updated.deepseek.model).toBe('deepseek-chat');
    expect(updated.binaries).toEqual({
      ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
      ffmpegPath: 'D:\\Bin\\ffmpeg.exe',
    });

    // Verify file actually exists in isolated temp dataDir
    const persistedPath = path.join(app.dataDir, 'settings.json');
    const rawDisk = await fs.readFile(persistedPath, 'utf8');
    expect(rawDisk).toContain(secretKey);

    // Restart server against the exact same dataDir and verify restoration
    await app.restart();

    const afterRestartRes = await fetch(`${app.baseUrl}/api/settings`);
    expect(afterRestartRes.status).toBe(200);
    const afterRestartText = await afterRestartRes.text();
    expect(afterRestartText).not.toContain(secretKey);

    const afterRestart = JSON.parse(afterRestartText) as PublicSettings;
    expect(afterRestart.defaultDownloadDir).toBe(customDownloadDir);
    expect(afterRestart.deepseek.hasApiKey).toBe(true);
    expect(afterRestart.deepseek.apiKeyMasked).toBe('sk-1****9876');
    expect(afterRestart.deepseek.baseUrl).toBe('https://relay.example.com/v1');
    expect(afterRestart.deepseek.model).toBe('deepseek-chat');
    expect(afterRestart.binaries).toEqual({
      ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
      ffmpegPath: 'D:\\Bin\\ffmpeg.exe',
    });
  });

  it('preserves existing API key when omitted in partial updates and clears it when empty string is sent', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-preserve-me-9999' },
      }),
    });

    // Partial update without apiKey should keep stored key
    const partialRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { model: 'deepseek-flash' },
      }),
    });
    expect(partialRes.status).toBe(200);
    const partial = (await partialRes.json()) as PublicSettings;
    expect(partial.deepseek.hasApiKey).toBe(true);
    expect(partial.deepseek.apiKeyMasked).toBe('sk-p****9999');

    // Explicit empty string clears the API key
    const clearRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: '' },
      }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as PublicSettings;
    expect(cleared.deepseek.hasApiKey).toBe(false);
    expect(cleared.deepseek.apiKeyMasked).toBe('');
  });

  it('rejects empty defaultDownloadDir and invalid DeepSeek Base URL with 400', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const badDirRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDownloadDir: '   ' }),
    });
    expect(badDirRes.status).toBe(400);

    const badUrlRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { baseUrl: 'not-a-valid-url' } }),
    });
    expect(badUrlRes.status).toBe(400);

    const ftpUrlRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { baseUrl: 'ftp://example.com' } }),
    });
    expect(ftpUrlRes.status).toBe(400);
  });
});
