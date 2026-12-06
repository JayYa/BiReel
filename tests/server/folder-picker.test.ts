import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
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
    const adapter = createSystemHostAdapter({ hostPlatform: host });
    const initialDir = os.tmpdir();

    const picked = await adapter.pickFolder(initialDir);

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
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await adapter.pickFolder('/definitely/not/here/bireel');

    expect(required(commands.commands[0], 'picker command').args).not.toContain('/definitely/not/here/bireel');
  });

  it('returns null when the user cancels the macOS dialog', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        throw exitError(1, '0:68: execution error: User canceled. (-128)');
      },
    });
    const host = createFakeHostPlatform('darwin', { commands });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.pickFolder()).resolves.toBeNull();
  });

  it('raises an error when osascript fails for a reason other than cancelling', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        throw exitError(1, '0:42: execution error: Not authorized to send Apple events. (-1743)');
      },
    });
    const host = createFakeHostPlatform('darwin', { commands });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.pickFolder()).rejects.toThrow('exit code 1');
  });
});

describe('Folder picker on Windows', () => {
  it('declares per-monitor V2 DPI awareness, with a system-aware fallback, before the first window is created', async () => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: 'D:\\Videos', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('win32', { commands });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await adapter.pickFolder();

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
    const adapter = createSystemHostAdapter({ hostPlatform: host });
    const initialDir = os.tmpdir();

    const picked = await adapter.pickFolder(initialDir);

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
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    const picked = await adapter.pickFolder();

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
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.pickFolder()).resolves.toBeNull();
  });

  it('raises an error when kdialog exits 1 with an error message', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === 'zenity') throw enoent(command);
        throw exitError(1, 'kdialog: cannot open display: ');
      },
    });
    const host = createFakeHostPlatform('linux', { commands });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.pickFolder()).rejects.toThrow('exit code 1');
  });

  it('reports FOLDER_PICKER_UNAVAILABLE when neither zenity nor kdialog exists', async () => {
    const host = createFakeHostPlatform('linux');
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    const error = await rejection(adapter.pickFolder());
    expect(error).toMatchObject({ code: 'FOLDER_PICKER_UNAVAILABLE' });
    expect(instanceOf(error, Error).message).toContain('请手动输入路径');
  });
});

describe('Folder picker availability', () => {
  it.each([
    ['win32', 'powershell'],
    ['darwin', 'osascript'],
  ] as const)('reports %s as available via %s', async (platform, tool) => {
    const adapter = createSystemHostAdapter({ hostPlatform: createFakeHostPlatform(platform) });

    await expect(adapter.checkFolderPicker()).resolves.toEqual({ available: true, tool });
  });

  it('reports Linux as available via kdialog when only kdialog is installed', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command, args) {
        if (command === 'which' && args[0] === 'kdialog') {
          return { stdout: '/usr/bin/kdialog\n', stderr: '' };
        }
        throw exitError(1);
      },
    });
    const host = createFakeHostPlatform('linux', { commands });
    const adapter = createSystemHostAdapter({ hostPlatform: host });

    await expect(adapter.checkFolderPicker()).resolves.toEqual({ available: true, tool: 'kdialog' });
  });

  it('reports Linux as unavailable when neither zenity nor kdialog is installed', async () => {
    const adapter = createSystemHostAdapter({ hostPlatform: createFakeHostPlatform('linux') });

    await expect(adapter.checkFolderPicker()).resolves.toEqual({ available: false, tool: null });
  });
});
