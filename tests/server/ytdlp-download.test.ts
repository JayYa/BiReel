import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import { YtDlpError, type YtDlpDownloadOptions, type YtDlpDownloadRequest } from '../../src/server/ytDlp/index.js';
import {
  createFakeChildProcess,
  createFakeHostPlatform,
  type FakeChildProcess,
  type FakeCommandRunner,
} from '../helpers/fakeHostPlatform.js';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';
import { instanceOf, rejection } from '../helpers/narrow.js';

const URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

function runOptions(overrides: Partial<YtDlpDownloadOptions> = {}): YtDlpDownloadOptions {
  return { signal: new AbortController().signal, onProgress: () => {}, ...overrides };
}

describe('yt-dlp module download', () => {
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

  function request(h: YtDlpModuleHarness, overrides: Partial<YtDlpDownloadRequest> = {}): YtDlpDownloadRequest {
    return {
      url: URL,
      qualityHeight: 1080,
      subtitleTrack: null,
      outputDir: path.join(h.settingsStore.dataDir, 'out'),
      baseFileName: 'Clip',
      inspectionSnapshotVideoId: null,
      ...overrides,
    };
  }

  it('downloads the Source Video at the Video Quality into the output location as MP4', async () => {
    const h = await harness({ download: (_call, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'video' } }) });
    const req = request(h);

    const result = await h.ytDlp.download(req, runOptions());

    expect(result).toEqual({ container: 'mp4' });
    expect(h.fake.calls).toHaveLength(1);
    expect(h.fake.calls[0]).toMatchObject({
      action: 'download',
      via: 'spawn',
      url: URL,
      cwd: req.outputDir,
      outputTemplate: path.join(req.outputDir, 'Clip.%(ext)s'),
      mergeOutputFormat: 'mp4/mkv',
      format: 'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b',
      jsRuntime: 'node:/usr/local/bin/node',
      subtitles: undefined,
      cookies: undefined,
    });
    expect(h.fake.calls[0]?.argv.slice(-2)).toEqual(['--', URL]);
  });

  it('retries once as MKV when the streams cannot be muxed into MP4', async () => {
    const h = await harness({
      download: (call, ctx) =>
        call.mergeOutputFormat === 'mkv'
          ? { files: { [ctx.outputPath('mkv')]: 'video' } }
          : { stderr: '[Merger] ERROR: Could not write header for output file #0\n', exitCode: 1 },
    });
    const req = request(h);

    const result = await h.ytDlp.download(req, runOptions());

    expect(result).toEqual({ container: 'mkv' });
    expect(h.fake.calls.map((c) => c.mergeOutputFormat)).toEqual(['mp4/mkv', 'mkv']);
    const [first, second] = h.fake.calls;
    const withoutMerge = (argv: string[] | undefined) =>
      argv?.filter((_arg, i, all) => all[i - 1] !== '--merge-output-format');
    expect(withoutMerge(second?.argv)).toEqual(withoutMerge(first?.argv));
  });

  it('does not retry a failure unrelated to the MP4 container', async () => {
    const h = await harness({
      download: () => ({ stderr: 'ERROR: [youtube] dQw4w9WgXcQ: Video unavailable\n', exitCode: 1 }),
    });

    await expect(h.ytDlp.download(request(h), runOptions())).rejects.toMatchObject({
      name: 'YtDlpError',
      failure: { kind: 'video_unavailable' },
    });
    expect(h.fake.calls).toHaveLength(1);
  });

  it('reports only parsed download progress and drops other output lines', async () => {
    const h = await harness({
      download: (_call, ctx) => ({
        lines: [
          { stream: 'stdout', text: '[youtube] dQw4w9WgXcQ: Downloading webpage' },
          { stream: 'stdout', text: '[download]  42.5% of ~100.00MiB at    3.20MiB/s ETA 00:12' },
          { stream: 'stderr', text: 'WARNING: something harmless' },
          { stream: 'stdout', text: '[download] 100% of  100.00MiB in 00:00:31 at 3.21MiB/s' },
        ],
        files: { [ctx.outputPath('mp4')]: 'video' },
      }),
    });
    const progress: unknown[] = [];

    await h.ytDlp.download(request(h), runOptions({ onProgress: (p) => progress.push(p) }));

    expect(progress).toEqual([
      { percent: 42.5, totalSizeText: '~100.00MiB', speedText: '3.20MiB/s', etaText: '00:12' },
      { percent: 100, totalSizeText: '100.00MiB', speedText: '3.21MiB/s' },
    ]);
  });

  it('reports MKV when yt-dlp merges into MKV on its own', async () => {
    const h = await harness({
      download: (_call, ctx) => ({
        lines: [{ stream: 'stdout', text: `[Merger] Merging formats into "${ctx.outputPath('mkv')}"` }],
        files: { [ctx.outputPath('mkv')]: 'video' },
      }),
    });

    await expect(h.ytDlp.download(request(h), runOptions())).resolves.toEqual({ container: 'mkv' });
    expect(h.fake.calls).toHaveLength(1);
  });

  it('rejects with an AbortError, not a yt-dlp failure, when the signal is aborted', async () => {
    const h = await harness({
      download: async (_call, ctx) => {
        await ctx.waitForAbort();
        return { stderr: 'ERROR: Interrupted by user\n', exitCode: 1 };
      },
    });
    const controller = new AbortController();

    const pending = h.ytDlp
      .download(request(h), runOptions({ signal: controller.signal }))
      .catch((err: unknown) => err);
    await expect.poll(() => h.fake.calls.length).toBe(1);
    controller.abort();
    const error = await pending;

    expect(error).toMatchObject({ name: 'AbortError' });
    expect(h.fake.calls).toHaveLength(1);
  });

  it('runs nothing when the signal is already aborted', async () => {
    const h = await harness({ download: () => ({}) });
    const controller = new AbortController();
    controller.abort();

    await expect(h.ytDlp.download(request(h), runOptions({ signal: controller.signal }))).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(h.fake.calls).toHaveLength(0);
  });

  it('fails as a missing yt-dlp when the executable cannot be spawned', async () => {
    const base = createFakeHostPlatform('linux');
    const spawnFails: HostPlatform = {
      ...base,
      commands: {
        ...base.commands,
        spawn: () => {
          const child = createFakeChildProcess();
          process.nextTick(() =>
            child.emit('error', Object.assign(new Error('spawn /opt/missing ENOENT'), { code: 'ENOENT' })),
          );
          return child;
        },
      },
    };
    const h = await harness({}, { hostPlatform: spawnFails });
    await h.settingsStore.update({ binaries: { ytDlpPath: '/opt/missing' } });

    const error = instanceOf(await rejection(h.ytDlp.download(request(h), runOptions())), YtDlpError);
    expect(error.failure.kind).toBe('yt_dlp_missing');
    expect(error.failure.message).toContain('无法下载');
  });

  it('runs the custom yt-dlp and passes the custom ffmpeg from the saved settings', async () => {
    const h = await harness({ download: (_call, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'v' } }) });
    await h.settingsStore.update({
      binaries: { ytDlpPath: String.raw`C:\Tools\yt-dlp.exe`, ffmpegPath: String.raw`D:\ffmpeg\bin\ffmpeg.exe` },
    });

    await h.ytDlp.download(request(h), runOptions());

    expect(h.fake.calls[0]?.command).toBe(String.raw`C:\Tools\yt-dlp.exe`);
    expect(h.fake.calls[0]?.ffmpegLocation).toBe(String.raw`D:\ffmpeg\bin\ffmpeg.exe`);
  });

  it('requests the Subtitle Track by origin and language', async () => {
    const h = await harness({ download: (_call, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'v' } }) });

    await h.ytDlp.download(
      request(h, {
        subtitleTrack: { id: 'en-auto', languageCode: 'en', languageName: 'English', origin: 'auto', isChinese: false },
      }),
      runOptions(),
    );

    expect(h.fake.calls[0]?.subtitles).toEqual({ origin: 'auto', langs: 'en', format: 'srt/vtt/best' });
  });

  it('passes the Synced Cookies file when the Cookie Source is the extension', async () => {
    const h = await harness({ download: (_call, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'v' } }) });
    await h.useCookieSource({ mode: 'extension' });
    await h.syncCookies();

    await h.ytDlp.download(request(h), runOptions());

    expect(h.fake.calls[0]?.cookies).toMatchObject({ kind: 'file', path: h.settingsStore.syncedCookies.filePath });
  });

  it('fails with setup guidance and never downloads when Synced Cookies were never synced', async () => {
    const h = await harness({ download: () => ({}) });
    await h.useCookieSource({ mode: 'extension' });

    await expect(h.ytDlp.download(request(h), runOptions())).rejects.toMatchObject({
      name: 'YtDlpError',
      failure: { kind: 'synced_cookies_missing' },
    });
    expect(h.fake.calls.filter((call) => call.action === 'download')).toHaveLength(0);
  });

  it('reports a missing yt-dlp before never-synced Synced Cookies', async () => {
    const missing = () => {
      throw Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' });
    };
    const h = await harness({ download: missing, version: missing });
    await h.useCookieSource({ mode: 'extension' });

    await expect(h.ytDlp.download(request(h), runOptions())).rejects.toMatchObject({
      name: 'YtDlpError',
      failure: { kind: 'yt_dlp_missing' },
    });
  });
});

describe('yt-dlp module download process handling', () => {
  const harnesses: YtDlpModuleHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  const RAW_BINARY = {
    win32: String.raw`C:\Tools\yt-dlp-raw.exe`,
    darwin: '/opt/yt-dlp-raw',
    linux: '/opt/yt-dlp-raw',
  };

  async function rawHarness(platform: 'win32' | 'darwin' | 'linux') {
    const base = createFakeHostPlatform(platform);
    const h = await createYtDlpModuleHarness({}, { hostPlatform: base });
    harnesses.push(h);
    await h.settingsStore.update({ binaries: { ytDlpPath: RAW_BINARY[platform], ffmpegPath: '/opt/ffmpeg' } });
    return { h, commands: base.commands };
  }

  function childAt(commands: FakeCommandRunner, index: number): FakeChildProcess {
    const child = commands.children[index];
    if (!child) throw new Error(`no child process #${index} was spawned`);
    return child;
  }

  function downloadRequest(h: YtDlpModuleHarness): YtDlpDownloadRequest {
    return {
      url: URL,
      qualityHeight: 720,
      subtitleTrack: null,
      outputDir: h.settingsStore.dataDir,
      baseFileName: 'Clip',
      inspectionSnapshotVideoId: null,
    };
  }

  it('joins progress lines split across output chunks', async () => {
    const { h, commands } = await rawHarness('linux');
    const progress: unknown[] = [];

    const download = h.ytDlp.download(downloadRequest(h), runOptions({ onProgress: (p) => progress.push(p) }));
    await expect.poll(() => commands.children.length).toBe(1);
    const child = childAt(commands, 0);
    child.stdout?.emit('data', Buffer.from('[download]  42.'));
    child.stdout?.emit('data', Buffer.from('5% of ~100.00MiB at    3.20MiB/s ETA 00:12\n'));
    child.finish(0);
    await download;

    expect(progress).toEqual([
      { percent: 42.5, totalSizeText: '~100.00MiB', speedText: '3.20MiB/s', etaText: '00:12' },
    ]);
  });

  it('kills the process tree with taskkill when a win32 download is cancelled', async () => {
    const { h, commands } = await rawHarness('win32');
    const controller = new AbortController();

    const download = h.ytDlp
      .download(downloadRequest(h), runOptions({ signal: controller.signal }))
      .catch((e: unknown) => e);
    await expect.poll(() => commands.children.length).toBe(1);
    const ytDlp = childAt(commands, 0);
    controller.abort();
    ytDlp.finish(1);

    expect(await download).toMatchObject({ name: 'AbortError' });
    const spawned = commands.commands.filter((c) => c.kind === 'spawn');
    expect(spawned.map((c) => [c.command, c.args])).toEqual([
      [RAW_BINARY.win32, expect.any(Array)],
      ['taskkill.exe', ['/pid', String(ytDlp.pid), '/T', '/F']],
    ]);
    expect(ytDlp.killSignals).toEqual([]);
  });

  it.each([
    ['exits non-zero', (taskkill: FakeChildProcess) => taskkill.finish(128)],
    ['fails to start', (taskkill: FakeChildProcess) => taskkill.emit('error', new Error('spawn taskkill.exe ENOENT'))],
  ] as const)('kills a cancelled win32 download directly when taskkill %s', async (_label, failTaskkill) => {
    const { h, commands } = await rawHarness('win32');
    const controller = new AbortController();

    const download = h.ytDlp
      .download(downloadRequest(h), runOptions({ signal: controller.signal }))
      .catch((e: unknown) => e);
    await expect.poll(() => commands.children.length).toBe(1);
    const ytDlp = childAt(commands, 0);
    controller.abort();
    await expect.poll(() => commands.children.length).toBe(2);
    failTaskkill(childAt(commands, 1));
    ytDlp.finish(1);
    await download;

    expect(ytDlp.killSignals).toEqual([undefined]);
  });

  it.each(['darwin', 'linux'] as const)('terminates a cancelled %s download with SIGTERM', async (platform) => {
    const { h, commands } = await rawHarness(platform);
    const controller = new AbortController();

    const download = h.ytDlp
      .download(downloadRequest(h), runOptions({ signal: controller.signal }))
      .catch((e: unknown) => e);
    await expect.poll(() => commands.children.length).toBe(1);
    const ytDlp = childAt(commands, 0);
    controller.abort();
    ytDlp.finish(143);

    expect(await download).toMatchObject({ name: 'AbortError' });
    expect(commands.commands.filter((c) => c.kind === 'spawn')).toHaveLength(1);
    expect(ytDlp.killSignals).toEqual(['SIGTERM']);
  });
});
