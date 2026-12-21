import { afterEach, describe, expect, it, vi } from 'vitest';
import { cached, environmentCheckWith, environmentCheckWithHost, stubConfig } from '../helpers/environmentCheck.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

describe('Environment Check probing the tools', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['win32', 'where.exe'],
    ['linux', 'which'],
  ] as const)('looks up each command only once on %s even when PATH lookup fails', async (platform, lookup) => {
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === lookup) throw new Error('lookup unavailable');
        return { stdout: command === 'yt-dlp' ? '2026.08.19' : 'ffmpeg version 7.1', stderr: '' };
      },
    });
    const host = createFakeHostPlatform(platform, { commands });
    const { environmentCheck } = environmentCheckWithHost(host);

    const result = await environmentCheck.run(cached);

    expect(result.ytDlp).toMatchObject({ available: true, resolvedPath: 'yt-dlp' });
    expect(result.ffmpeg).toMatchObject({ available: true, resolvedPath: 'ffmpeg' });
    const lookups = commands.commands.filter(({ command }) => command === lookup);
    expect(lookups).toHaveLength(2);
    expect(lookups.map(({ args }) => args)).toEqual(expect.arrayContaining([['ffmpeg'], ['yt-dlp']]));
  });

  it('reports the path of a custom command name after probing it by name', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command, args) {
        if (command === 'my-yt-dlp') return { stdout: '2026.08.19', stderr: '' };
        if (command === 'which' && args[0] === 'my-yt-dlp') return { stdout: '/bin/my-yt-dlp', stderr: '' };
        throw new Error('not found');
      },
    });
    const { environmentCheck } = environmentCheckWithHost(createFakeHostPlatform('linux', { commands }), {
      config: stubConfig({ ytDlpPath: 'my-yt-dlp', ffmpegPath: '/bin/ffmpeg' }),
    });

    const result = await environmentCheck.run(cached);

    expect(result.ytDlp).toMatchObject({ available: true, resolvedPath: '/bin/my-yt-dlp' });
    expect(commands.commands.filter(({ command }) => command === 'which')).toHaveLength(1);
  });

  it('probes the saved custom binary paths and reports them', async () => {
    const { environmentCheck, calls } = environmentCheckWith({
      config: stubConfig({ ytDlpPath: 'C:\\Tools\\yt-dlp.exe', ffmpegPath: 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe' }),
    });

    const result = await environmentCheck.run(cached);

    expect(calls.probes.ytDlpPaths).toEqual(['C:\\Tools\\yt-dlp.exe']);
    expect(calls.probes.ffmpegPaths).toEqual(['C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe']);
    expect(result.ytDlp.customPath).toBe('C:\\Tools\\yt-dlp.exe');
    expect(result.ffmpeg.customPath).toBe('C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
  });

  it('reports a failing probe command as unavailable with its error and keeps the other result', async () => {
    const { environmentCheck } = environmentCheckWith({
      binaries: {
        async ffmpeg() {
          throw new Error('EACCES: lookup failed');
        },
      },
    });

    const result = await environmentCheck.run(cached);

    expect(result.status).toBe('tools_missing');
    expect(result.ytDlp).toMatchObject({ available: true, version: '2026.08.19' });
    expect(result.ffmpeg).toMatchObject({
      available: false,
      version: null,
      resolvedPath: 'ffmpeg',
      error: 'EACCES: lookup failed',
    });
    expect(result.ffmpeg.installHint).toContain('ffmpeg');
  });

  it('falls back to the custom path when probing a custom binary fails', async () => {
    const { environmentCheck } = environmentCheckWith({
      config: stubConfig({ ytDlpPath: '/opt/tools/yt-dlp' }),
      binaries: {
        async ytDlp() {
          throw new Error('EPERM');
        },
      },
    });

    const result = await environmentCheck.run(cached);

    expect(result.ytDlp).toMatchObject({ available: false, resolvedPath: '/opt/tools/yt-dlp', error: 'EPERM' });
  });

  it('reports both tools unavailable when the real lookup throws', async () => {
    const hostPlatform = createFakeHostPlatform('linux');
    Object.defineProperty(hostPlatform, 'homedir', {
      get() {
        throw new Error('homedir unavailable');
      },
    });
    const { environmentCheck } = environmentCheckWithHost(hostPlatform);

    const result = await environmentCheck.run(cached);

    expect(result.status).toBe('tools_missing');
    for (const [entry, binary] of [
      [result.ytDlp, 'yt-dlp'],
      [result.ffmpeg, 'ffmpeg'],
    ] as const) {
      expect(entry).toMatchObject({
        available: false,
        version: null,
        resolvedPath: binary,
        error: 'homedir unavailable',
      });
    }
  });
});
