import { describe, expect, it } from 'vitest';
import { createSystemHostAdapter, type YtDlpDownloadProgress } from '../../src/server/hostAdapter.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

function spawnedYtDlp(host: ReturnType<typeof createFakeHostPlatform>) {
  const child = host.commands.children[0];
  if (!child?.stdout) {
    throw new Error('yt-dlp was never spawned');
  }
  return Object.assign(child, { stdout: child.stdout });
}

describe('system hostAdapter.downloadWithYtDlp streams yt-dlp output', () => {
  it('buffers cross-chunk progress lines and caps retained logs in system hostAdapter.downloadWithYtDlp', async () => {
    const progressEvents: YtDlpDownloadProgress[] = [];
    const host = createFakeHostPlatform('linux');

    const download = createSystemHostAdapter({ hostPlatform: host }).downloadWithYtDlp({
      ytDlpPath: '/usr/bin/yt-dlp',
      ffmpegPath: '/usr/bin/ffmpeg',
      args: [],
      onProgress(p) {
        progressEvents.push(p);
      },
    });
    await expect.poll(() => host.commands.children.length).toBe(1);
    const child = spawnedYtDlp(host);
    child.stdout.emit('data', Buffer.from('[download]  42.'));
    child.stdout.emit('data', Buffer.from('5% of ~100.00MiB at    3.20MiB/s ETA 00:12\n'));
    child.stdout.emit('data', Buffer.from(`${'A'.repeat(400_000)}\nTAIL_MARKER\n`));
    child.finish(0);
    const result = await download;

    expect(result.exitCode).toBe(0);
    expect(
      progressEvents.some(
        (p) => p.percent === 42.5 && p.speedText === '3.20MiB/s' && p.etaText === '00:12',
      ),
    ).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(262_144);
    expect(result.stdout).toContain('TAIL_MARKER');

    const abortController = new AbortController();
    const abortHost = createFakeHostPlatform('linux');
    const abortedDownload = createSystemHostAdapter({ hostPlatform: abortHost }).downloadWithYtDlp({
      ytDlpPath: '/usr/bin/yt-dlp',
      ffmpegPath: '/usr/bin/ffmpeg',
      args: [],
      signal: abortController.signal,
      onProgress() {
        abortController.abort();
      },
    });
    await expect.poll(() => abortHost.commands.children.length).toBe(1);
    const abortedChild = spawnedYtDlp(abortHost);
    abortedChild.stdout.emit(
      'data',
      Buffer.from('[download]  10.0% of ~10.00MiB at 1.00MiB/s ETA 00:09\n'),
    );
    expect(abortController.signal.aborted).toBe(true);
    expect(abortedChild.killSignals).toEqual(['SIGTERM']);
    abortedChild.finish(143);
    expect((await abortedDownload).exitCode).not.toBe(0);
  });
});
