import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { createSystemDesktopShell, FolderPickerUnavailableError } from '../../src/server/desktopShell/index.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { instanceOf, rejection, required } from '../helpers/narrow.js';

const PROMPT_ZH_HANS = '选择 BiReel 默认下载目录';
const PROMPT_ZH_HANT = '選擇 BiReel 預設下載目錄';
const PROMPT_EN = 'Select BiReel Default Download Folder';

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
    expect(script).toContain(`"${PROMPT_ZH_HANS}"`);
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

  it.each([
    [{ env: { LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' } }, PROMPT_ZH_HANS],
    [{ env: { LANG: 'zh_SG.UTF-8' } }, PROMPT_ZH_HANS],
    [{ env: { LANG: 'zh-Hans-HK' } }, PROMPT_ZH_HANS],
    [{ env: { LANG: 'zh_TW.UTF-8' } }, PROMPT_ZH_HANT],
    [{ env: { LC_MESSAGES: 'zh_HK.UTF-8' } }, PROMPT_ZH_HANT],
    [{ env: { LANG: 'zh-Hant-MO' } }, PROMPT_ZH_HANT],
    [{ env: { LANG: 'en_US.UTF-8' } }, PROMPT_EN],
    [{ env: { LANG: 'ja_JP.UTF-8' } }, PROMPT_EN],
    [{ env: { LANG: 'C.UTF-8' }, locale: 'en-US' }, PROMPT_EN],
    [{ env: {}, locale: 'zh-TW' }, PROMPT_ZH_HANT],
  ])('matches the macOS prompt language for %o', async (overrides, expectedPrompt) => {
    const commands = createFakeCommandRunner({
      async execFile() {
        return { stdout: '/Users/tester/Downloads/\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('darwin', { ...overrides, commands });
    const shell = createSystemDesktopShell(host);

    await shell.pickFolder();

    const { args } = required(commands.commands[0], 'picker command');
    const script = args.filter((_, i) => args[i - 1] === '-e').join('\n');
    expect(script).toContain(`"${expectedPrompt}"`);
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
        [
          '--file-selection',
          '--directory',
          `--title=${PROMPT_ZH_HANS}`,
          `--filename=${initialDir.replace(/\/*$/, '/')}`,
        ],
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
      ['kdialog', ['--getexistingdirectory', '/home/tester', '--title', PROMPT_ZH_HANS]],
    ]);
  });

  it('matches the Linux dialog title to the host locale on zenity and kdialog', async () => {
    const commands = createFakeCommandRunner({
      async execFile(command) {
        if (command === 'zenity') throw enoent(command);
        return { stdout: '/home/tester/Downloads\n', stderr: '' };
      },
    });
    const host = createFakeHostPlatform('linux', { env: { LANG: 'en_US.UTF-8' }, commands });
    const shell = createSystemDesktopShell(host);

    await shell.pickFolder();

    expect(commands.commands.map((c) => [c.command, c.args])).toEqual([
      ['zenity', ['--file-selection', '--directory', `--title=${PROMPT_EN}`, '--filename=/home/tester/']],
      ['kdialog', ['--getexistingdirectory', '/home/tester', '--title', PROMPT_EN]],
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
