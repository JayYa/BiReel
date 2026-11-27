import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveDefaultDataDir,
  resolveDefaultDownloadDir,
} from '../../src/server/settingsStore.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

const home = path.join(os.tmpdir(), 'bireel-platform-home');

describe('Default data directory follows platform conventions', () => {
  it('uses ~/Library/Application Support/BiReel on macOS', () => {
    const host = createFakeHostPlatform('darwin', {
      homedir: home,
      env: { XDG_CONFIG_HOME: path.join(home, 'xdg'), APPDATA: path.join(home, 'roaming') },
    });
    expect(resolveDefaultDataDir(host)).toBe(
      path.join(home, 'Library', 'Application Support', 'BiReel'),
    );
  });

  it('uses $XDG_CONFIG_HOME/BiReel on Linux when it is an absolute path', () => {
    const xdg = path.join(os.tmpdir(), 'bireel-xdg-config');
    const host = createFakeHostPlatform('linux', { homedir: home, env: { XDG_CONFIG_HOME: xdg } });
    expect(resolveDefaultDataDir(host)).toBe(path.join(xdg, 'BiReel'));
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['relative', 'relative/config'],
  ])('falls back to ~/.config/BiReel on Linux when XDG_CONFIG_HOME is %s', (_label, value) => {
    const host = createFakeHostPlatform('linux', { homedir: home, env: { XDG_CONFIG_HOME: value } });
    expect(resolveDefaultDataDir(host)).toBe(path.join(home, '.config', 'BiReel'));
  });

  it('prefers BIREEL_DATA_DIR over XDG_CONFIG_HOME on Linux', () => {
    const override = path.join(os.tmpdir(), 'bireel-override');
    const host = createFakeHostPlatform('linux', {
      homedir: home,
      env: { BIREEL_DATA_DIR: override, XDG_CONFIG_HOME: path.join(os.tmpdir(), 'xdg') },
    });
    expect(resolveDefaultDataDir(host)).toBe(path.resolve(override));
  });

  it('ignores XDG_CONFIG_HOME on Windows and keeps %APPDATA%/BiReel', () => {
    const appData = path.join(os.tmpdir(), 'roaming');
    const host = createFakeHostPlatform('win32', {
      homedir: home,
      env: { APPDATA: appData, XDG_CONFIG_HOME: path.join(os.tmpdir(), 'xdg') },
    });
    expect(resolveDefaultDataDir(host)).toBe(path.join(appData, 'BiReel'));
  });
});

describe('Default download directory follows platform conventions', () => {
  let root: string;
  let linuxHome: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-user-dirs-'));
    linuxHome = path.join(root, 'home');
    await fs.mkdir(path.join(linuxHome, '.config'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function writeUserDirs(content: string, configHome = path.join(linuxHome, '.config')) {
    await fs.mkdir(configHome, { recursive: true });
    await fs.writeFile(path.join(configHome, 'user-dirs.dirs'), content, 'utf8');
  }

  it('uses an absolute XDG_DOWNLOAD_DIR from user-dirs.dirs on Linux', async () => {
    const downloads = path.join(root, 'media', 'Téléchargements');
    await writeUserDirs(
      [
        '# This file is written by xdg-user-dirs-update',
        'XDG_DESKTOP_DIR="$HOME/Desktop"',
        `XDG_DOWNLOAD_DIR="${downloads}"`,
        '',
      ].join('\n'),
    );
    const host = createFakeHostPlatform('linux', { homedir: linuxHome });
    expect(resolveDefaultDownloadDir(host)).toBe(path.join(downloads, 'BiReel'));
  });

  it('expands $HOME in XDG_DOWNLOAD_DIR', async () => {
    await writeUserDirs('XDG_DOWNLOAD_DIR="$HOME/下载"\n');
    const host = createFakeHostPlatform('linux', { homedir: linuxHome });
    expect(resolveDefaultDownloadDir(host)).toBe(path.join(linuxHome, '下载', 'BiReel'));
  });

  it('reads user-dirs.dirs from $XDG_CONFIG_HOME when set', async () => {
    const configHome = path.join(root, 'xdg-config');
    await writeUserDirs('XDG_DOWNLOAD_DIR="$HOME/Incoming"\n', configHome);
    await writeUserDirs('XDG_DOWNLOAD_DIR="$HOME/Wrong"\n');
    const host = createFakeHostPlatform('linux', {
      homedir: linuxHome,
      env: { XDG_CONFIG_HOME: configHome },
    });
    expect(resolveDefaultDownloadDir(host)).toBe(path.join(linuxHome, 'Incoming', 'BiReel'));
  });

  it('falls back to ~/Downloads/BiReel on Linux when user-dirs.dirs is missing', () => {
    const host = createFakeHostPlatform('linux', { homedir: linuxHome });
    expect(resolveDefaultDownloadDir(host)).toBe(path.join(linuxHome, 'Downloads', 'BiReel'));
  });

  it.each([
    ['has no XDG_DOWNLOAD_DIR entry', 'XDG_DESKTOP_DIR="$HOME/Desktop"\n'],
    ['has an unquoted value', 'XDG_DOWNLOAD_DIR=$HOME/Downloads2\n'],
    ['has a relative value', 'XDG_DOWNLOAD_DIR="Downloads2"\n'],
    ['has an empty value', 'XDG_DOWNLOAD_DIR=""\n'],
    ['only points at $HOME itself', 'XDG_DOWNLOAD_DIR="$HOME/"\n'],
    ['is commented out', '# XDG_DOWNLOAD_DIR="$HOME/Downloads2"\n'],
  ])('falls back to ~/Downloads/BiReel on Linux when user-dirs.dirs %s', async (_label, content) => {
    await writeUserDirs(content);
    const host = createFakeHostPlatform('linux', { homedir: linuxHome });
    expect(resolveDefaultDownloadDir(host)).toBe(path.join(linuxHome, 'Downloads', 'BiReel'));
  });

  it.each(['win32', 'darwin'] as const)(
    'uses ~/Downloads/BiReel on %s and ignores user-dirs.dirs',
    async (platform) => {
      await writeUserDirs('XDG_DOWNLOAD_DIR="$HOME/Elsewhere"\n');
      const host = createFakeHostPlatform(platform, { homedir: linuxHome });
      expect(resolveDefaultDownloadDir(host)).toBe(path.join(linuxHome, 'Downloads', 'BiReel'));
    },
  );
});
