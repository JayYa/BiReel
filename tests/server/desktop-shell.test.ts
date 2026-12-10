import os from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  createSystemDesktopShell,
  FolderPickerBusyError,
  FolderPickerUnavailableError,
} from '../../src/server/desktopShell.js';
import { isRecord } from '../../src/shared/guards.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeCommandRunner, createFakeHostPlatform, type FakeChildProcess } from '../helpers/fakeHostPlatform.js';
import { instanceOf, rejection, required } from '../helpers/narrow.js';

const PROMPT = '选择 BiReel 默认下载目录';

function exitError(code: number, stderr = ''): Error {
  return Object.assign(new Error(`Command failed with exit code ${code}`), { code, stderr });
}

function enoent(command: string): Error {
  return Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
}

describe('Folder picker on macOS', () => {
  it('runs osascript choose folder with the Chinese prompt and the initial directory', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: '/Users/tester/Movies/BiReel/\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('darwin', { commands });
    const shell = createSystemDesktopShell(host);
    const initialDir = os.tmpdir();

    const picked = await shell.pickFolder(initialDir);

    expect(picked).toBe('/Users/tester/Movies/BiReel');
    expect(commands.commands).toHaveLength(1);
    const { command, args } = required(commands.commands[0], 'picker command');
    expect(command).toBe('osascript');
    const script = args.filter((_, i) => args[i - 1] === '-e').join('\n');
    expect(script).toContain('choose folder');
    expect(script).toContain(`"${PROMPT}"`);
    expect(script).toContain('default location');
    expect(args[args.length - 1]).toBe(initialDir);
  });

  it('omits the initial directory when it does not exist', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: '/Volumes/Media/\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('darwin', { commands });
    const shell = createSystemDesktopShell(host);

    await shell.pickFolder('/definitely/not/here/bireel');

    expect(required(commands.commands[0], 'picker command').args).not.toContain('/definitely/not/here/bireel');
  });

  it('returns null when the user cancels the macOS dialog', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        throw exitError(1, '0:68: execution error: User canceled. (-128)');
      },
    });
    const host = createFakeHostPlatform('darwin', { commands });
    const shell = createSystemDesktopShell(host);

    await expect(shell.pickFolder()).resolves.toBeNull();
  });

  it('raises an error when osascript fails for a reason other than cancelling', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        throw exitError(1, '0:42: execution error: Not authorized to send Apple events. (-1743)');
      },
    });
    const host = createFakeHostPlatform('darwin', { commands });
    const shell = createSystemDesktopShell(host);

    await expect(shell.pickFolder()).rejects.toThrow('exit code 1');
  });
});

function parseFakeWorkerRequest(line: string): { id: number; initialDir?: string } {
  const parsed: unknown = JSON.parse(line);
  if (!isRecord(parsed) || typeof parsed.id !== 'number') {
    throw new Error(`Invalid fake worker request: ${line}`);
  }
  return typeof parsed.initialDir === 'string' ? { id: parsed.id, initialDir: parsed.initialDir } : { id: parsed.id };
}

function wireFakeWindowsWorker(
  child: FakeChildProcess,
  responder: (req: {
    id: number;
    initialDir?: string;
  }) => { cancelled: boolean; path: string | null } | { crash: true },
): Array<{ id: number; initialDir?: string }> {
  const received: Array<{ id: number; initialDir?: string }> = [];
  let buffer = '';
  child.stdin.on('data', (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        const req = parseFakeWorkerRequest(line);
        received.push(req);
        const reply = responder(req);
        if ('crash' in reply) {
          child.finish(1);
        } else {
          child.writeStdout(`${JSON.stringify({ id: req.id, ...reply })}\n`);
        }
      }
      newlineIndex = buffer.indexOf('\n');
    }
  });
  return received;
}

describe('Folder picker on Windows', () => {
  it('reuses a warmed PowerShell STA helper across warmup and multiple pickFolder calls', async () => {
    const host = createFakeHostPlatform('win32', { env: { PATH: 'C:\\Windows' } });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    expect(host.commands.commands).toHaveLength(1);
    expect(host.commands.commands[0]).toMatchObject({
      kind: 'spawn',
      command: 'powershell.exe',
      args: ['-NoProfile', '-NoLogo', '-NonInteractive', '-STA', '-Command', expect.any(String)],
      options: { env: { PATH: 'C:\\Windows' }, windowsHide: true },
    });

    const worker = required(host.commands.children[0], 'windows worker');
    const received = wireFakeWindowsWorker(worker, (req) =>
      req.id === 1 ? { cancelled: false, path: 'D:\\Videos' } : { cancelled: true, path: null },
    );

    const first = await shell.pickFolder('D:\\Start');
    const second = await shell.pickFolder();

    expect(first).toBe('D:\\Videos');
    expect(second).toBeNull();
    expect(host.commands.commands).toHaveLength(1);
    expect(received).toEqual([{ id: 1, initialDir: 'D:\\Start' }, { id: 2 }]);

    await shell.dispose();
    expect(worker.stdin.writableEnded).toBe(true);
  });

  it('declares per-monitor V2 DPI awareness before UI init and uses IFileOpenDialog with FolderBrowserDialog fallback', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const { args } = required(host.commands.commands[0], 'picker command');
    const script = required(args[args.length - 1], 'powershell script');
    const perMonitorV2 = script.indexOf('SetProcessDpiAwarenessContext((IntPtr)(-4))');
    const systemAwareFallback = script.indexOf('SetProcessDPIAware()');
    const firstWindow = script.indexOf('EnableVisualStyles');
    expect(perMonitorV2).toBeGreaterThanOrEqual(0);
    expect(systemAwareFallback).toBeGreaterThanOrEqual(0);
    expect(firstWindow).toBeGreaterThan(Math.max(perMonitorV2, systemAwareFallback));
    expect(script).toContain('IFileOpenDialog');
    expect(script).toContain('0x00000020');
    expect(script).toContain('FolderBrowserDialog');

    await shell.dispose();
  });

  it('rejects concurrent pickFolder requests with FOLDER_PICKER_BUSY while a dialog is already open', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    const firstPick = shell.pickFolder('D:\\Start');
    const worker = required(host.commands.children[0], 'windows worker');

    const busyError = await rejection(shell.pickFolder('D:\\Other'));
    expect(busyError).toBeInstanceOf(FolderPickerBusyError);
    expect(busyError).toMatchObject({ code: 'FOLDER_PICKER_BUSY' });

    worker.writeStdout(`${JSON.stringify({ id: 1, cancelled: false, path: 'D:\\Picked' })}\n`);
    await expect(firstPick).resolves.toBe('D:\\Picked');
    await shell.dispose();
  });

  it('transparently restarts the helper and retries once when it crashes mid-request', async () => {
    const secondSpawned = Promise.withResolvers<FakeChildProcess>();
    const baseCommands = createFakeCommandRunner();
    const commands = {
      ...baseCommands,
      spawn(command: string, args: readonly string[], options: Parameters<typeof baseCommands.spawn>[2]) {
        const child = baseCommands.spawn(command, args, options);
        if (baseCommands.children.length === 2) {
          secondSpawned.resolve(required(baseCommands.children[1], 'second worker'));
        }
        return child;
      },
    };
    const host = createFakeHostPlatform('win32', { commands });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const firstWorker = required(baseCommands.children[0], 'first worker');
    wireFakeWindowsWorker(firstWorker, () => ({ crash: true }));

    const pickPromise = shell.pickFolder('D:\\Start');
    const secondWorker = await secondSpawned.promise;

    expect(baseCommands.children).toHaveLength(2);
    secondWorker.writeStdout(`${JSON.stringify({ id: 2, cancelled: false, path: 'D:\\Recovered' })}\n`);

    await expect(pickPromise).resolves.toBe('D:\\Recovered');
    await shell.dispose();
  });

  it('ignores late close events from an idle-retired worker so a replacement pick succeeds', async () => {
    const clock = createFakeClock();
    const host = createFakeHostPlatform('win32', { clock });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const retiredWorker = required(host.commands.children[0], 'retired worker');
    await clock.advance(5 * 60 * 1000);
    expect(retiredWorker.stdin.writableEnded).toBe(true);

    const pickPromise = shell.pickFolder('D:\\Start');
    const replacementWorker = required(host.commands.children[1], 'replacement worker');

    retiredWorker.finish(0);
    replacementWorker.writeStdout(`${JSON.stringify({ id: 1, cancelled: false, path: 'D:\\Replacement' })}\n`);

    await expect(pickPromise).resolves.toBe('D:\\Replacement');
    await shell.dispose();
  });

  it('recovers when the warmed worker stdin is already ended instead of hanging', async () => {
    const secondSpawned = Promise.withResolvers<FakeChildProcess>();
    const baseCommands = createFakeCommandRunner();
    const commands = {
      ...baseCommands,
      spawn(command: string, args: readonly string[], options: Parameters<typeof baseCommands.spawn>[2]) {
        const child = baseCommands.spawn(command, args, options);
        if (baseCommands.children.length === 2) {
          secondSpawned.resolve(required(baseCommands.children[1], 'second worker'));
        }
        return child;
      },
    };
    const host = createFakeHostPlatform('win32', { commands });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const deadStdinWorker = required(baseCommands.children[0], 'dead stdin worker');
    deadStdinWorker.stdin.end();

    const pickPromise = shell.pickFolder('D:\\Start');
    const secondWorker = await secondSpawned.promise;
    secondWorker.writeStdout(`${JSON.stringify({ id: 2, cancelled: false, path: 'D:\\Alive' })}\n`);

    await expect(pickPromise).resolves.toBe('D:\\Alive');
    await shell.dispose();
  });

  it('does not retry when the helper stays alive and reports a script error', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const worker = required(host.commands.children[0], 'windows worker');
    const received = wireFakeWindowsWorker(worker, () => ({ cancelled: false, path: null }));
    worker.stdin.removeAllListeners('data');
    let requestCount = 0;
    worker.stdin.on('data', () => {
      requestCount += 1;
      worker.writeStdout(`${JSON.stringify({ id: requestCount, error: 'Dialog failed' })}\n`);
    });

    await expect(shell.pickFolder('D:\\Start')).rejects.toThrow('Dialog failed');
    expect(requestCount).toBe(1);
    expect(received).toHaveLength(0);
    expect(host.commands.children).toHaveLength(1);
    await shell.dispose();
  });

  it('reclaims the idle Windows helper after 5 minutes without activity', async () => {
    const clock = createFakeClock();
    const host = createFakeHostPlatform('win32', { clock });
    const shell = createSystemDesktopShell(host);

    shell.warmupFolderPicker();
    const worker = required(host.commands.children[0], 'windows worker');

    await clock.advance(5 * 60 * 1000 - 1);
    expect(worker.stdin.writableEnded).toBe(false);

    await clock.advance(1);
    expect(worker.stdin.writableEnded).toBe(true);

    worker.finish(0);
    shell.warmupFolderPicker();
    expect(host.commands.children).toHaveLength(2);
    await shell.dispose();
  });
});

describe('Folder picker on Linux', () => {
  it('runs zenity directory selection with the Chinese title and initial directory', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: '/home/tester/视频\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('linux', { commands });
    const shell = createSystemDesktopShell(host);
    const initialDir = os.tmpdir();

    const picked = await shell.pickFolder(initialDir);

    expect(picked).toBe('/home/tester/视频');
    expect(commands.commands.map((c) => [c.command, c.args])).toEqual([
      [
        'zenity',
        ['--file-selection', '--directory', `--title=${PROMPT}`, `--filename=${initialDir.replace(/\/*$/, '/')}`],
      ],
    ]);
  });

  it('falls back to kdialog when zenity is missing, starting from the home directory', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === 'zenity') throw enoent(command);
        return { stdout: '/home/tester/Downloads\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('linux', { commands });
    const shell = createSystemDesktopShell(host);

    const picked = await shell.pickFolder();

    expect(picked).toBe('/home/tester/Downloads');
    expect(commands.commands.map((c) => [c.command, c.args])).toEqual([
      ['zenity', expect.any(Array)],
      ['kdialog', ['--getexistingdirectory', '/home/tester', '--title', PROMPT]],
    ]);
  });

  it('returns null when the user cancels zenity', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        throw exitError(1);
      },
    });
    const host = createFakeHostPlatform('linux', { commands });
    const shell = createSystemDesktopShell(host);

    await expect(shell.pickFolder()).resolves.toBeNull();
  });

  it('raises an error when kdialog exits 1 with an error message', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === 'zenity') throw enoent(command);
        throw exitError(1, 'kdialog: cannot open display: ');
      },
    });
    const host = createFakeHostPlatform('linux', { commands });
    const shell = createSystemDesktopShell(host);

    await expect(shell.pickFolder()).rejects.toThrow('exit code 1');
  });

  it('reports FOLDER_PICKER_UNAVAILABLE when neither zenity nor kdialog exists', async () => {
    const host = createFakeHostPlatform('linux');
    const shell = createSystemDesktopShell(host);

    const error = await rejection(shell.pickFolder());
    expect(error).toBeInstanceOf(FolderPickerUnavailableError);
    expect(error).toMatchObject({ code: 'FOLDER_PICKER_UNAVAILABLE' });
    expect(instanceOf(error, Error).message).toContain('请手动输入路径');
  });
});

describe('Opening folders and the browser', () => {
  it.each([
    ['win32', 'explorer.exe'],
    ['darwin', 'open'],
    ['linux', 'xdg-open'],
  ] as const)('opens a folder on %s with %s', async (platform, expectedCommand) => {
    const host = createFakeHostPlatform(platform);
    const shell = createSystemDesktopShell(host);

    await shell.openFolder(os.tmpdir());

    expect(host.commands.commands.map((c) => [c.command, c.args])).toEqual([[expectedCommand, [os.tmpdir()]]]);
  });

  it('rejects opening a folder that does not exist without running any command', async () => {
    const host = createFakeHostPlatform('linux');
    const shell = createSystemDesktopShell(host);

    await expect(shell.openFolder('/definitely/not/here/bireel')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(host.commands.commands).toEqual([]);
  });

  it.each([
    ['win32', 'cmd.exe', ['/c', 'start', '', 'http://127.0.0.1:3179/']],
    ['darwin', 'open', ['http://127.0.0.1:3179/']],
    ['linux', 'xdg-open', ['http://127.0.0.1:3179/']],
  ] as const)('opens the browser on %s with %s', async (platform, expectedCommand, expectedArgs) => {
    const host = createFakeHostPlatform(platform);
    const shell = createSystemDesktopShell(host);

    await shell.openBrowser('http://127.0.0.1:3179');

    expect(host.commands.commands.map((c) => [c.command, c.args])).toEqual([[expectedCommand, expectedArgs]]);
  });

  it('refuses to open a browser URL with an unsupported protocol', async () => {
    const host = createFakeHostPlatform('win32');
    const shell = createSystemDesktopShell(host);

    await expect(shell.openBrowser('file:///C:/Windows/System32/calc.exe')).rejects.toThrow(
      'Unsupported browser URL protocol: file:',
    );
    expect(host.commands.commands).toEqual([]);
  });
});
