import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { createSystemDesktopShell, FolderPickerUnavailableError } from '../../src/server/desktopShell.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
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

describe('Folder picker on Windows', () => {
  it('runs the PowerShell folder picker with the initial directory in its environment', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: 'D:\\Videos\r\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('win32', { env: { PATH: 'C:\\Windows' }, commands });
    const shell = createSystemDesktopShell(host);

    const picked = await shell.pickFolder('D:\\Start');

    expect(picked).toBe('D:\\Videos');
    expect(commands.commands).toHaveLength(1);
    expect(commands.commands[0]).toMatchObject({
      command: 'powershell.exe',
      args: ['-NoProfile', '-STA', '-Command', expect.any(String)],
      options: { env: { PATH: 'C:\\Windows', BIREEL_INITIAL_DIR: 'D:\\Start' } },
    });
  });

  it('declares per-monitor V2 DPI awareness, with a system-aware fallback, before the first window is created', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: 'D:\\Videos', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('win32', { commands });
    const shell = createSystemDesktopShell(host);

    await shell.pickFolder();

    const { args } = required(commands.commands[0], 'picker command');
    const script = required(args[args.length - 1], 'powershell script');
    const perMonitorV2 = script.indexOf('SetProcessDpiAwarenessContext($DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)');
    const systemAwareFallback = script.lastIndexOf('SetProcessDPIAware()');
    const firstWindow = script.indexOf('EnableVisualStyles');
    expect(perMonitorV2).toBeGreaterThanOrEqual(0);
    expect(systemAwareFallback).toBeGreaterThanOrEqual(0);
    expect(firstWindow).toBeGreaterThan(Math.max(perMonitorV2, systemAwareFallback));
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
