import { afterEach, describe, expect, it } from 'vitest';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';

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

  it('returns the metadata JSON yt-dlp prints for the URL', async () => {
    const h = await harness({
      inspect: (call) => ({ json: { id: 'dQw4w9WgXcQ', title: `for ${call.url}` } }),
    });

    const stdout = await h.ytDlp.inspect(URL);

    expect(JSON.parse(stdout)).toEqual({ id: 'dQw4w9WgXcQ', title: `for ${URL}` });
    expect(h.fake.calls).toHaveLength(1);
    expect(h.fake.calls[0]).toMatchObject({ action: 'inspect', url: URL, cookies: undefined });
    expect(h.fake.calls[0]?.argv.slice(-2)).toEqual(['--', URL]);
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

  it('runs the custom yt-dlp path from the saved settings', async () => {
    const h = await harness(okInspect);
    await h.settingsStore.update({ binaries: { ytDlpPath: String.raw`C:\Tools\yt-dlp.exe` } });

    await h.ytDlp.inspect(URL);

    expect(h.fake.calls[0]?.command).toBe(String.raw`C:\Tools\yt-dlp.exe`);
  });

  it('reads browser cookies when the Cookie Source is Firefox', async () => {
    const h = await harness(okInspect);
    await h.useCookieSource({ mode: 'browser', browser: 'firefox' });

    await h.ytDlp.inspect(URL);

    expect(h.fake.calls[0]?.cookies).toEqual({ kind: 'browser', browser: 'firefox' });
  });

  it('passes the Synced Cookies file when the Cookie Source is the extension', async () => {
    const h = await harness(okInspect);
    await h.useCookieSource({ mode: 'extension' });
    await h.syncCookies();

    await h.ytDlp.inspect(URL);

    const cookies = h.fake.calls[0]?.cookies;
    expect(cookies).toMatchObject({ kind: 'file', path: h.settingsStore.syncedCookies.filePath });
    expect(cookies?.kind === 'file' && cookies.content).toContain('synced-sid');
  });
});
