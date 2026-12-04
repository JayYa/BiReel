import { describe, expect, it } from 'vitest';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { expectShape, rejection } from '../helpers/narrow.js';
import { createYtDlpModuleHarness } from '../helpers/ytDlpModule.js';
import { isString, objectOf } from '../../src/shared/guards.js';

describe('fake yt-dlp on the CommandRunner seam', () => {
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
