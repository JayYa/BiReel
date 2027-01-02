import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  isCookiesTestResponse,
  isPickFolderResponse,
  isApiErrorResponse,
  isPublicSettings,
} from '../../src/shared/payloadGuards.js';
import { DEFAULT_DEEPSEEK_BASE_URL, DEFAULT_DEEPSEEK_MODEL } from '../../src/shared/types.js';
import {
  resolveCompanionExtensionDir,
  createSettings,
  type CookieTestTarget,
} from '../../src/server/settings/index.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { parseJson, readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function createIsolatedSettings(dir: string, targets: CookieTestTarget[] = []) {
  return createSettings({
    dataDir: dir,
    hostPlatform: createFakeHostPlatform('linux'),
    testCookies: async (target) => {
      targets.push(target);
      return { ok: true, mode: target.cookies.mode, message: 'ok', latencyMs: 0 };
    },
    testDeepSeek: async () => {
      throw new Error('unexpected testDeepSeek call');
    },
  });
}

describe('GET/PUT /api/settings and restart persistence', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('resolves a Cookie Source and yt-dlp path from a Settings Draft without changing Saved Settings', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-settings-cookie-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const targets: CookieTestTarget[] = [];
    const settings = createIsolatedSettings(dir, targets);
    await settings.update({ cookieSource: { mode: 'none' }, binaries: { ytDlpPath: 'saved', ffmpegPath: 'encoder' } });
    await settings.testCookies({ cookieSource: { mode: 'browser', browser: 'firefox' }, ytDlpPath: ' draft ' });
    await settings.testCookies({ ytDlpPath: '  ' });
    await settings.testCookies({ cookieSource: { mode: 'extension' }, cookiesFile: '/untrusted' });
    expect(targets).toEqual([
      { cookies: { mode: 'browser', browser: 'firefox' }, ytDlpPath: 'draft' },
      { cookies: { mode: 'none' } },
      { cookies: { mode: 'extension', cookiesFile: null } },
    ]);
    expect(await settings.readCookieSource()).toEqual({ mode: 'none' });
    expect((await settings.getConfig()).binaries).toEqual({ ytDlpPath: 'saved', ffmpegPath: 'encoder' });
  });

  it('locates the bundled Companion Extension', () => {
    expect(resolveCompanionExtensionDir()).toBe(path.resolve(import.meta.dirname, '../../extension'));
  });
  it('distinguishes an empty Companion Extension sync from a missing sync over HTTP', async () => {
    const fakeYtDlp = createFakeYtDlp();
    const app = await createTestApp({ freshInstall: true, fakeYtDlp });
    harnesses.push(app);
    const check = async () =>
      readJson(
        await fetch(app.baseUrl + '/api/settings/cookies/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
        isCookiesTestResponse,
      );
    expect(await check()).toMatchObject({ ok: false, mode: 'extension', failure: { kind: 'synced_cookies_missing' } });
    const push = (origin: string) =>
      fetch(app.baseUrl + '/api/extension/cookies', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cookies: [] }),
      });
    expect((await push('chrome-extension://untrusted')).status).toBe(403);
    expect((await push('chrome-extension://ighlflclkcpokiapafflhbhplbljbghk')).status).toBe(200);
    expect(await check()).toMatchObject({ ok: true, mode: 'extension' });
    expect(fakeYtDlp.calls.find((call) => call.action === 'cookieTest')?.cookies).toMatchObject({
      kind: 'file',
      path: path.join(app.dataDir, 'synced-cookies.txt'),
    });
  });

  it('checks the draft Cookie Source and yt-dlp path through POST /api/settings/cookies/test', async () => {
    const fakeYtDlp = createFakeYtDlp();
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);
    const ytDlpPath = path.join(app.dataDir, 'draft', 'yt-dlp.exe');
    const response = await fetch(`${app.baseUrl}/api/settings/cookies/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'browser', browser: 'firefox' }, ytDlpPath }),
    });
    expect(response.status).toBe(200);
    expect(await readJson(response, isCookiesTestResponse)).toMatchObject({ ok: true, mode: 'browser' });
    expect(fakeYtDlp.calls).toContainEqual(
      expect.objectContaining({
        action: 'cookieTest',
        command: ytDlpPath,
        cookies: { kind: 'browser', browser: 'firefox' },
      }),
    );
  });

  it('starts the folder picker at the trimmed draft path or falls back to the saved Download Root', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    const draft = path.join(app.dataDir, 'draft');
    for (const initialDir of [`  ${draft}  `, '   ']) {
      const response = await fetch(`${app.baseUrl}/api/settings/pick-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initialDir }),
      });
      expect(await readJson(response, isPickFolderResponse)).toEqual({ cancelled: true, path: null });
    }
    expect(app.desktopShellCalls.pickFolderInitialDirs).toEqual([draft, app.defaultDownloadDir]);
  });

  it('returns sensible defaults including deepseek-flash and none CookieSource before any save', async () => {
    const app = await createTestApp({ freshInstall: true });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings`);
    expect(res.status).toBe(200);
    const settings = await readJson(res, isPublicSettings);

    expect(settings.defaultDownloadDir).toBe(app.defaultDownloadDir);
    expect(settings.dataDir).toBe(app.dataDir);
    expect(settings.deepseek.hasApiKey).toBe(false);
    expect(settings.translationConfigured).toBe(false);
    expect(settings.deepseek.apiKeyMasked).toBe('');
    expect(settings.deepseek.baseUrl).toBe(DEFAULT_DEEPSEEK_BASE_URL);
    expect(settings.deepseek.model).toBe(DEFAULT_DEEPSEEK_MODEL);
    expect(settings.binaries.ytDlpPath).toBe('');
    expect(settings.binaries.ffmpegPath).toBe('');
    expect(settings.cookieSource).toEqual({ mode: 'extension' });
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

    const updated = parseJson(updatedText, isPublicSettings);
    expect(updated.defaultDownloadDir).toBe(customDownloadDir);
    expect(updated.deepseek.hasApiKey).toBe(true);
    expect(updated.translationConfigured).toBe(true);
    expect(updated.deepseek.apiKeyMasked).toBe('sk-1****9876');
    expect(updated.deepseek.baseUrl).toBe('https://relay.example.com/v1');
    expect(updated.deepseek.model).toBe('deepseek-chat');
    expect(updated.binaries).toEqual({
      ytDlpPath: 'D:\\Bin\\yt-dlp.exe',
      ffmpegPath: 'D:\\Bin\\ffmpeg.exe',
    });

    const persistedPath = path.join(app.dataDir, 'settings.json');
    const rawDisk = await fs.readFile(persistedPath, 'utf8');
    expect(rawDisk).toContain(secretKey);

    await app.restart();

    const afterRestartRes = await fetch(`${app.baseUrl}/api/settings`);
    expect(afterRestartRes.status).toBe(200);
    const afterRestartText = await afterRestartRes.text();
    expect(afterRestartText).not.toContain(secretKey);

    const afterRestart = parseJson(afterRestartText, isPublicSettings);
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

  it('preserves existing API key when omitted in partial updates and clears it when clearApiKey is sent', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-preserve-me-9999' },
      }),
    });

    const partialRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { model: 'deepseek-flash' },
      }),
    });
    expect(partialRes.status).toBe(200);
    const partial = await readJson(partialRes, isPublicSettings);
    expect(partial.deepseek.hasApiKey).toBe(true);
    expect(partial.translationConfigured).toBe(true);
    expect(partial.deepseek.apiKeyMasked).toBe('sk-p****9999');

    const clearRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: '', clearApiKey: true },
      }),
    });
    expect(clearRes.status).toBe(200);
    const cleared = await readJson(clearRes, isPublicSettings);
    expect(cleared.deepseek.hasApiKey).toBe(false);
    expect(cleared.translationConfigured).toBe(false);
    expect(cleared.deepseek.apiKeyMasked).toBe('');
  });

  it('rejects an empty Download Root and invalid DeepSeek Base URLs with 400 SETTINGS_SAVE_FAILED', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const badDirRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDownloadDir: '   ' }),
    });
    expect(badDirRes.status).toBe(400);
    expect((await readJson(badDirRes, isApiErrorResponse)).code).toBe('SETTINGS_SAVE_FAILED');

    for (const invalidBaseUrl of ['not-a-valid-url', '/', '  ///  ']) {
      const badUrlRes = await fetch(`${app.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { baseUrl: invalidBaseUrl } }),
      });
      expect(badUrlRes.status).toBe(400);
      const badUrlBody = await readJson(badUrlRes, isApiErrorResponse);
      expect(badUrlBody.code).toBe('SETTINGS_SAVE_FAILED');
      expect(badUrlBody.error).toContain('格式不正确');
    }

    const ftpUrlRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { baseUrl: 'ftp://example.com' } }),
    });
    expect(ftpUrlRes.status).toBe(400);
    const ftpUrlBody = await readJson(ftpUrlRes, isApiErrorResponse);
    expect(ftpUrlBody.code).toBe('SETTINGS_SAVE_FAILED');
    expect(ftpUrlBody.error).toContain('仅支持 http:// 或 https://');
  });

  it('rejects an invalid Cookie Source with 400 INVALID_COOKIE_SOURCE', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cookieSource: { mode: 'browser', browser: 'chrome' } }),
    });

    expect(res.status).toBe(400);
    expect((await readJson(res, isApiErrorResponse)).code).toBe('INVALID_COOKIE_SOURCE');
  });

  it('passes a persistence I/O failure through as 500 INTERNAL_ERROR', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    failFsCallFor('rename', path.join(app.dataDir, 'settings.json'), 'EACCES');

    const res = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ binaries: { ytDlpPath: '/opt/bin/yt-dlp' } }),
    });

    expect(res.status).toBe(500);
    expect((await readJson(res, isApiErrorResponse)).code).toBe('INTERNAL_ERROR');
    const saved = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
    expect(saved.binaries.ytDlpPath).toBe('');
  });

  it('saves the DeepSeek Base URL without a trailing slash and fills blank Base URL or model with defaults', async () => {
    const app = await createTestApp();
    harnesses.push(app);
    const put = (deepseek: Record<string, string>) =>
      fetch(`${app.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek }),
      });

    const slashRes = await put({ baseUrl: '  https://relay.example.com/v1/  ', model: 'deepseek-chat' });
    expect(slashRes.status).toBe(200);
    await app.restart();
    const saved = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
    expect(saved.deepseek.baseUrl).toBe('https://relay.example.com/v1');

    const blankRes = await put({ baseUrl: '   ', model: '  ' });
    expect(blankRes.status).toBe(200);
    await app.restart();
    const blank = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
    expect(blank.deepseek.baseUrl).toBe('https://api.deepseek.com');
    expect(blank.deepseek.model).toBe('deepseek-flash');
  });

  it('starts normally and reads back the default Base URL when settings.json holds an invalid one', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    for (const storedBaseUrl of ['not-a-valid-url', 'ftp://example.com']) {
      await fs.writeFile(
        path.join(app.dataDir, 'settings.json'),
        JSON.stringify({
          version: 1,
          deepseek: { apiKey: 'sk-stored', baseUrl: storedBaseUrl, model: 'deepseek-chat' },
        }),
        'utf8',
      );
      await app.restart();

      const settings = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
      expect(settings.deepseek.baseUrl).toBe(DEFAULT_DEEPSEEK_BASE_URL);
      expect(settings.deepseek.model).toBe('deepseek-chat');
      expect(settings.deepseek.hasApiKey).toBe(true);
    }
  });

  it('masks blank, short and long DeepSeek API Keys in public settings', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-settings-mask-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const settings = createIsolatedSettings(dir);

    expect((await settings.update({ deepseek: { apiKey: '   ' } })).deepseek).toMatchObject({
      hasApiKey: false,
      apiKeyMasked: '',
    });
    expect((await settings.update({ deepseek: { apiKey: ' sk-1234 ' } })).deepseek.apiKeyMasked).toBe('sk****');
    expect((await settings.update({ deepseek: { apiKey: 'sk-12345' } })).deepseek.apiKeyMasked).toBe('sk****');
    expect((await settings.update({ deepseek: { apiKey: 'sk-1234567890abcd' } })).deepseek.apiKeyMasked).toBe(
      'sk-1****abcd',
    );
    expect((await settings.getPublicSettings()).deepseek.apiKeyMasked).toBe('sk-1****abcd');
  });

  it('serializes concurrent Settings updates cleanly without losing fields or leaking .tmp files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-settings-race-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));

    const settings = createIsolatedSettings(dir);

    await Promise.all([
      settings.update({ binaries: { ytDlpPath: 'C:\\Tools\\yt-dlp.exe' } }),
      settings.update({ binaries: { ffmpegPath: 'C:\\Tools\\ffmpeg.exe' } }),
      settings.update({ deepseek: { apiKey: 'sk-concurrent-key', model: 'deepseek-chat' } }),
      settings.update({ defaultDownloadDir: path.join(dir, 'videos') }),
      settings.update({ cookieSource: { mode: 'browser', browser: 'firefox' } }),
    ]);

    const config = await settings.getConfig();
    expect(config.binaries.ytDlpPath).toBe('C:\\Tools\\yt-dlp.exe');
    expect(config.binaries.ffmpegPath).toBe('C:\\Tools\\ffmpeg.exe');
    expect(config.deepseek.apiKey).toBe('sk-concurrent-key');
    expect(config.deepseek.model).toBe('deepseek-chat');
    expect(config.defaultDownloadDir).toBe(path.join(dir, 'videos'));
    expect(config.cookieSource).toEqual({ mode: 'browser', browser: 'firefox' });

    const reloaded = createIsolatedSettings(dir);
    expect(await reloaded.getConfig()).toEqual(config);

    const entries = await fs.readdir(dir);
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
