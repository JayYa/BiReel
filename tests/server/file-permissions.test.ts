import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app.js';
import { privateFileModes } from '../../src/server/filePermissions.js';
import { createHostPlatform } from '../../src/server/hostPlatform.js';
import { SettingsStore } from '../../src/server/settingsStore.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

const VALID_COOKIES = '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t2147483647\tSID\tabc\n';

describe('privateFileModes', () => {
  it('restricts sensitive files to 0600 and the data directory to 0700 on macOS and Linux', () => {
    expect(privateFileModes(createFakeHostPlatform('linux'))).toEqual({ file: 0o600, dir: 0o700 });
    expect(privateFileModes(createFakeHostPlatform('darwin'))).toEqual({ file: 0o600, dir: 0o700 });
  });

  it('applies no POSIX modes on Windows', () => {
    expect(privateFileModes(createFakeHostPlatform('win32'))).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('POSIX permissions on the real file system', () => {
  const tempDirs: string[] = [];

  async function makeTempRoot(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-perms-'));
    tempDirs.push(dir);
    return dir;
  }

  async function modeOf(target: string): Promise<number> {
    return (await fs.stat(target)).mode & 0o777;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('saves settings.json with mode 0600 inside a 0700 data directory', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    const store = new SettingsStore({ dataDir, defaultDownloadDir: path.join(root, 'dl') });

    await store.update({ deepseek: { apiKey: 'sk-secret-key-123456' } });

    expect(await modeOf(store.settingsFilePath)).toBe(0o600);
    expect(await modeOf(dataDir)).toBe(0o700);
  });

  it('keeps settings.json at 0600 when overwriting a file that was more permissive', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    const settingsPath = path.join(dataDir, 'settings.json');
    await fs.writeFile(settingsPath, '{}', { mode: 0o644 });
    await fs.chmod(settingsPath, 0o644);
    const store = new SettingsStore({ dataDir, defaultDownloadDir: path.join(root, 'dl') });

    await store.update({ deepseek: { apiKey: 'sk-secret-key-123456' } });

    expect(await modeOf(settingsPath)).toBe(0o600);
  });

  it('saves an uploaded cookies.txt with mode 0600', async () => {
    const root = await makeTempRoot();
    const store = new SettingsStore({
      dataDir: path.join(root, 'data'),
      defaultDownloadDir: path.join(root, 'dl'),
    });

    await store.saveUploadedCookies('cookies.txt', VALID_COOKIES);

    expect(await modeOf(store.getCookiesFilePath())).toBe(0o600);
    expect(await modeOf(store.settingsFilePath)).toBe(0o600);
  });

  it('tightens an existing, more permissive data directory to 0700 at startup', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.chmod(dataDir, 0o755);

    const app = createApp({ dataDir, defaultDownloadDir: path.join(root, 'dl') });
    try {
      await app.start(0, '127.0.0.1');
      expect(await modeOf(dataDir)).toBe(0o700);
    } finally {
      await app.stop();
    }
  });

  it('leaves modes untouched when the host platform is Windows', async () => {
    const root = await makeTempRoot();
    const dataDir = path.join(root, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.chmod(dataDir, 0o755);
    const store = new SettingsStore({
      dataDir,
      defaultDownloadDir: path.join(root, 'dl'),
      hostPlatform: createHostPlatform({ platform: 'win32' }),
    });

    await store.ensureDataDir();
    await store.update({ deepseek: { apiKey: 'sk-secret-key-123456' } });

    expect(await modeOf(dataDir)).toBe(0o755);
  });
});
