import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVideoFolders, type VideoFolders } from '../../src/server/videoFolder/index.js';
import { systemClock, type Clock } from '../../src/server/clock.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { failFsCallFor } from '../helpers/fsFailure.js';

const tempRoots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

async function makeDownloadDir(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-video-folder-'));
  tempRoots.push(root);
  return root;
}

describe('remove', () => {
  const VIDEO_ID = 'abc12345678';

  interface RemovalSetup {
    downloadDir: string;
    dataDir?: string;
    homedir?: string;
    cwd?: string;
    clock?: Clock;
  }

  function videoFoldersFor(setup: RemovalSetup): VideoFolders {
    const overrides: { homedir?: string; cwd?: string } = {};
    if (setup.homedir) overrides.homedir = setup.homedir;
    if (setup.cwd) overrides.cwd = setup.cwd;
    return createVideoFolders({
      clock: setup.clock ?? systemClock,
      host: createFakeHostPlatform(process.platform === 'win32' ? 'win32' : 'linux', overrides),
      dataDir: setup.dataDir ?? path.join(os.tmpdir(), 'bireel-video-folder-data'),
    });
  }

  async function removeAt(
    setup: RemovalSetup,
    videoFolder: string,
    videoId = VIDEO_ID,
  ): Promise<boolean> {
    return videoFoldersFor(setup)
      .at({ videoFolder, baseFileName: 'Demo Video' })
      .remove({ defaultDownloadDir: setup.downloadDir, videoId });
  }

  async function makeFolder(dir: string): Promise<string> {
    await fs.mkdir(path.join(dir, 'source'), { recursive: true });
    await fs.writeFile(path.join(dir, 'Demo Video.mp4'), 'video', 'utf8');
    return dir;
  }

  const UNSAFE_PATH = { name: 'VideoFolderError', kind: 'unsafe_path' };
  const DELETE_FAILED = { name: 'VideoFolderError', kind: 'delete_failed' };

  it('recursively deletes the Video Folder and reports that something was deleted', async () => {
    const downloadDir = await makeDownloadDir();
    const folder = await makeFolder(path.join(downloadDir, `Demo Video [${VIDEO_ID}]`));
    await fs.writeFile(path.join(folder, 'source', 'Demo Video.en.srt'), 'subtitle', 'utf8');

    await expect(removeAt({ downloadDir }, folder)).resolves.toBe(true);
    await expect(fs.access(folder)).rejects.toThrow();
  });

  it('reports false when the Video Folder is already gone', async () => {
    const downloadDir = await makeDownloadDir();

    await expect(removeAt({ downloadDir }, path.join(downloadDir, `Demo Video [${VIDEO_ID}]`))).resolves.toBe(
      false,
    );
  });

  it('refuses an empty or relative path', async () => {
    const downloadDir = await makeDownloadDir();

    await expect(removeAt({ downloadDir }, '')).rejects.toMatchObject(UNSAFE_PATH);
    await expect(removeAt({ downloadDir }, `relative/Demo Video [${VIDEO_ID}]`)).rejects.toMatchObject(UNSAFE_PATH);
  });

  it('refuses the filesystem root', async () => {
    const downloadDir = await makeDownloadDir();

    await expect(removeAt({ downloadDir }, path.parse(downloadDir).root)).rejects.toMatchObject(UNSAFE_PATH);
  });

  it('refuses the default download dir itself and its ancestors', async () => {
    const root = await makeDownloadDir();
    const downloadDir = await makeFolder(path.join(root, `Downloads [${VIDEO_ID}]`, 'BiReel'));

    await expect(removeAt({ downloadDir }, downloadDir, 'BiReel')).rejects.toMatchObject(UNSAFE_PATH);
    await expect(removeAt({ downloadDir }, path.dirname(downloadDir))).rejects.toMatchObject(UNSAFE_PATH);
    await expect(fs.access(downloadDir)).resolves.toBeUndefined();
  });

  it('refuses the data dir, home dir and working dir and their ancestors', async () => {
    const downloadDir = await makeDownloadDir();
    const folder = await makeFolder(path.join(downloadDir, `Demo Video [${VIDEO_ID}]`));

    await expect(removeAt({ downloadDir, dataDir: folder }, folder)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(removeAt({ downloadDir, dataDir: path.join(folder, 'appdata') }, folder)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(removeAt({ downloadDir, homedir: path.join(folder, 'home') }, folder)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(removeAt({ downloadDir, cwd: path.join(folder, 'project') }, folder)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(fs.access(folder)).resolves.toBeUndefined();
  });

  it('compares protected dirs case-insensitively', async () => {
    const downloadDir = await makeDownloadDir();
    const folder = await makeFolder(path.join(downloadDir, `demo video [${VIDEO_ID}]`));

    await expect(removeAt({ downloadDir, dataDir: path.join(downloadDir, `DEMO VIDEO [${VIDEO_ID}]`, 'appdata') }, folder)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(fs.access(folder)).resolves.toBeUndefined();
  });

  it('refuses a folder not named `<title> [<videoId>]` for the Job video', async () => {
    const downloadDir = await makeDownloadDir();
    const other = await makeFolder(path.join(downloadDir, 'Wrong Name [other999999]'));
    const untitled = await makeFolder(path.join(downloadDir, `[${VIDEO_ID}]`));

    await expect(removeAt({ downloadDir }, other)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(removeAt({ downloadDir }, untitled)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(fs.access(other)).resolves.toBeUndefined();
  });

  it('matches the folder name against the sanitized video id', async () => {
    const downloadDir = await makeDownloadDir();
    const folder = await makeFolder(path.join(downloadDir, 'Demo Video [abcd]'));

    await expect(removeAt({ downloadDir }, folder, ' ab/c..d ')).resolves.toBe(true);
  });

  it('refuses a regular file in place of the folder', async () => {
    const downloadDir = await makeDownloadDir();
    const file = path.join(downloadDir, `Demo Video [${VIDEO_ID}]`);
    await fs.writeFile(file, 'not a folder', 'utf8');

    await expect(removeAt({ downloadDir }, file)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(fs.access(file)).resolves.toBeUndefined();
  });

  it('refuses a symbolic link and leaves its target alone', async () => {
    const downloadDir = await makeDownloadDir();
    const target = await makeFolder(path.join(downloadDir, 'elsewhere'));
    const link = path.join(downloadDir, `Demo Video [${VIDEO_ID}]`);
    await fs.symlink(target, link, 'junction');

    await expect(removeAt({ downloadDir }, link)).rejects.toMatchObject(UNSAFE_PATH);
    await expect(fs.access(path.join(target, 'Demo Video.mp4'))).resolves.toBeUndefined();
  });

  it('retries a folder held by a Windows file lock', async () => {
    const downloadDir = await makeDownloadDir();
    const folder = await makeFolder(path.join(downloadDir, `Demo Video [${VIDEO_ID}]`));
    failFsCallFor('rm', folder, 'EBUSY', { times: 2 });
    const clock = createFakeClock();

    const removed = removeAt({ downloadDir, clock }, folder);
    await clock.waitForTimer(30);
    await clock.advance(30);
    await clock.waitForTimer(60);
    await clock.advance(60);

    await expect(removed).resolves.toBe(true);
    await expect(fs.access(folder)).rejects.toThrow();
  });

  it('fails with delete_failed when the folder cannot be deleted', async () => {
    const downloadDir = await makeDownloadDir();
    const folder = await makeFolder(path.join(downloadDir, `Demo Video [${VIDEO_ID}]`));
    failFsCallFor('rm', folder, 'EIO');

    await expect(removeAt({ downloadDir }, folder)).rejects.toMatchObject(DELETE_FAILED);
    await expect(fs.access(folder)).resolves.toBeUndefined();
  });
});
