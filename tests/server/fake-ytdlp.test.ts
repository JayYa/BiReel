import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { expectShape, rejection } from '../helpers/narrow.js';
import { createYtDlpModuleHarness } from '../helpers/ytDlpModule.js';
import { isString, objectOf } from '../../src/shared/guards.js';

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-fake-ytdlp-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function collectStream(stream: NodeJS.ReadableStream | null | undefined): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    stream?.on('data', (chunk: Buffer | string) => (text += chunk.toString()));
    stream?.on('end', () => resolve(text));
  });
}

describe('fake yt-dlp on the CommandRunner seam', () => {
  it('parses a download argv into a structured call, writes files and streams lines in order', async () => {
    const dir = await makeTempDir();
    const ytDlp = createFakeYtDlp({
      download: () => ({
        files: { 'clip.mp4': 'video-bytes' },
        lines: [
          { stream: 'stdout', text: '[download]  42.0% of 10.00MiB at 1.00MiB/s ETA 00:05' },
          { stream: 'stderr', text: 'WARNING: something' },
          { stream: 'stdout', text: '[download] 100% of 10.00MiB' },
        ],
        exitCode: 3,
      }),
    });
    const runner = ytDlp.wrap(createFakeCommandRunner());

    const child = runner.spawn(
      '/opt/bin/yt-dlp',
      [
        '--js-runtimes',
        'node:/usr/bin/node',
        '--ffmpeg-location',
        '/opt/bin/ffmpeg',
        '--cookies',
        path.join(dir, 'missing-cookies.txt'),
        '--no-playlist',
        '--newline',
        '-f',
        'bv*+ba/b',
        '--merge-output-format',
        'mkv',
        '-o',
        path.join(dir, 'clip.%(ext)s'),
        '--write-auto-subs',
        '--sub-langs',
        'en-orig',
        '--sub-format',
        'srt/vtt/best',
        '--',
        'https://www.youtube.com/watch?v=abc',
      ],
      { cwd: dir },
    );
    const stdout = collectStream(child.stdout);
    const stderr = collectStream(child.stderr);
    const exitCode = await new Promise<number | null>((resolve) => child.on('close', resolve));

    expect(exitCode).toBe(3);
    expect(await stdout).toBe('[download]  42.0% of 10.00MiB at 1.00MiB/s ETA 00:05\n[download] 100% of 10.00MiB\n');
    expect(await stderr).toBe('WARNING: something\n');
    expect(await fs.readFile(path.join(dir, 'clip.mp4'), 'utf8')).toBe('video-bytes');
    expect(ytDlp.calls).toEqual([
      expect.objectContaining({
        action: 'download',
        via: 'spawn',
        command: '/opt/bin/yt-dlp',
        cwd: dir,
        url: 'https://www.youtube.com/watch?v=abc',
        cookies: { kind: 'file', path: path.join(dir, 'missing-cookies.txt'), content: null },
        jsRuntime: 'node:/usr/bin/node',
        ffmpegLocation: '/opt/bin/ffmpeg',
        outputTemplate: path.join(dir, 'clip.%(ext)s'),
        mergeOutputFormat: 'mkv',
        format: 'bv*+ba/b',
        subtitles: { origin: 'auto', langs: 'en-orig', format: 'srt/vtt/best' },
      }),
    ]);
  });

  it('parses a cookie test argv and fails it with the declared stderr and exit code', async () => {
    const h = await createYtDlpModuleHarness({
      cookieTest: () => ({ stderr: 'ERROR: could not copy Firefox cookie database', exitCode: 1 }),
    });
    try {
      const result = await h.ytDlp.testCookies({ cookieSource: { mode: 'browser', browser: 'firefox' } });

      expect(result).toMatchObject({
        ok: false,
        failure: { detail: 'ERROR: could not copy Firefox cookie database' },
      });
      expect(h.fake.calls).toEqual([
        expect.objectContaining({
          action: 'cookieTest',
          via: 'execFile',
          command: 'yt-dlp',
          cookies: { kind: 'browser', browser: 'firefox' },
          jsRuntime: 'node:/usr/local/bin/node',
          url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
        }),
      ]);
    } finally {
      await h.cleanup();
    }
  });

  it('lets a download handler wait for the abort signal BiReel sends on cancel', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const h = await createYtDlpModuleHarness(
        {
          async download(_call, ctx) {
            await ctx.waitForAbort();
            return { stderr: 'interrupted' };
          },
        },
        { hostPlatform: createFakeHostPlatform(platform) },
      );
      try {
        const controller = new AbortController();
        const download = h.ytDlp
          .download(
            {
              url: 'https://www.youtube.com/watch?v=abc',
              qualityHeight: 720,
              subtitleTrack: null,
              outputDir: h.settingsStore.dataDir,
              baseFileName: 'clip',
              inspectionSnapshotVideoId: null,
            },
            { signal: controller.signal, onProgress: () => {} },
          )
          .catch((err: unknown) => err);
        await expect.poll(() => h.fake.calls.length).toBe(1);
        controller.abort();

        expect(await download).toMatchObject({ name: 'AbortError' });
      } finally {
        await h.cleanup();
      }
    }
  });

  it('rejects an aborted execFile call with an AbortError', async () => {
    const ytDlp = createFakeYtDlp({
      async inspect(_call, ctx) {
        await ctx.waitForAbort();
        return { json: {} };
      },
    });
    const runner = ytDlp.wrap(createFakeCommandRunner());
    const controller = new AbortController();

    const pending = runner.execFile('yt-dlp', ['--dump-single-json', '--', 'https://www.youtube.com/watch?v=abc'], {
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('hands non-yt-dlp commands to the fallback fake host platform runner', async () => {
    const fallback = createFakeCommandRunner({
      execFile: async (command) => ({ stdout: `ran ${command}`, stderr: '' }),
    });
    const ytDlp = createFakeYtDlp();
    const runner = ytDlp.wrap(fallback);

    await expect(runner.execFile('ffmpeg', ['-version'], {})).resolves.toEqual({
      stdout: 'ran ffmpeg',
      stderr: '',
    });
    runner.spawn('xdg-open', ['/tmp'], {});

    expect(ytDlp.calls).toEqual([]);
    expect(fallback.commands.map((c) => [c.kind, c.command])).toEqual([
      ['execFile', 'ffmpeg'],
      ['spawn', 'xdg-open'],
    ]);
  });

  it('fails a call with no declared handler so a missing stub is loud', async () => {
    const runner = createFakeYtDlp().wrap(createFakeCommandRunner());

    const error = await rejection(runner.execFile('yt-dlp', ['--dump-single-json', '--', 'https://youtu.be/x'], {}));
    expect(expectShape(error, objectOf({ stderr: isString })).stderr).toContain('no handler for action "inspect"');
  });
});
