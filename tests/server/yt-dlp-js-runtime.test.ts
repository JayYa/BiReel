import { describe, expect, it } from 'vitest';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

const NODE_EXECUTABLE = '/opt/bireel/runtime/node';

function hostRunningOn(nodeExecutable: string) {
  const commands = createFakeCommandRunner({
    async execFile(command) {
      if (command === 'which') {
        throw Object.assign(new Error('not found'), { code: 1 });
      }
      return { stdout: '{}', stderr: '' };
    },
  });
  return createFakeHostPlatform('linux', { commands, nodeExecutable });
}

function ytDlpArgs(host: ReturnType<typeof hostRunningOn>): string[] {
  const call = host.commands.commands.find((c) => c.command === '/usr/bin/yt-dlp');
  if (!call) {
    throw new Error('yt-dlp was never run');
  }
  return call.args;
}

function jsRuntimeOf(args: string[]): string | undefined {
  const index = args.indexOf('--js-runtimes');
  return index === -1 ? undefined : args[index + 1];
}

describe('yt-dlp solves JS challenges with the Node that runs BiReel', () => {
  it('inspect hands yt-dlp the Node executable', async () => {
    const host = hostRunningOn(NODE_EXECUTABLE);
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await adapter.inspectVideo({
      url: 'https://www.youtube.com/watch?v=abc12345678',
      ytDlpPath: '/usr/bin/yt-dlp',
      cookieArgs: [],
    });

    const args = ytDlpArgs(host);
    expect(jsRuntimeOf(args)).toBe(`node:${NODE_EXECUTABLE}`);
    expect(args).not.toContain('--remote-components');
  });

  it('the cookie test hands yt-dlp the Node executable', async () => {
    const host = hostRunningOn(NODE_EXECUTABLE);
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await adapter.testCookies({ ytDlpPath: '/usr/bin/yt-dlp', cookieArgs: [] });

    const args = ytDlpArgs(host);
    expect(jsRuntimeOf(args)).toBe(`node:${NODE_EXECUTABLE}`);
    expect(args).not.toContain('--remote-components');
  });

  it('download hands yt-dlp the Node executable', async () => {
    const host = hostRunningOn(NODE_EXECUTABLE);
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    const download = adapter.downloadWithYtDlp({
      args: ['--', 'https://www.youtube.com/watch?v=abc12345678'],
      ytDlpPath: '/usr/bin/yt-dlp',
      ffmpegPath: '/usr/bin/ffmpeg',
      cookieArgs: [],
    });
    await expect.poll(() => host.commands.children.length).toBe(1);
    host.commands.children[0]?.finish(0);
    await download;

    const args = ytDlpArgs(host);
    expect(jsRuntimeOf(args)).toBe(`node:${NODE_EXECUTABLE}`);
    expect(args).not.toContain('--remote-components');
  });
});

describe('a Windows Node path reaches yt-dlp intact', () => {
  it('keeps spaces and the drive colon in one --js-runtimes value', async () => {
    const ytDlp = String.raw`C:\Tools\yt-dlp.exe`;
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: '{}', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('win32', {
      commands,
      nodeExecutable: String.raw`C:\Program Files\nodejs\node.exe`,
    });

    await createSystemHostAdapter({ hostPlatform: host }).inspectVideo({
      url: 'https://www.youtube.com/watch?v=abc12345678',
      ytDlpPath: ytDlp,
      cookieArgs: [],
    });

    const args = host.commands.commands.find((c) => c.command === ytDlp)?.args ?? [];
    expect(args.slice(0, 2)).toEqual([
      '--js-runtimes',
      String.raw`node:C:\Program Files\nodejs\node.exe`,
    ]);
  });
});
