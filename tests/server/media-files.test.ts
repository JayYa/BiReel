import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupPartFiles,
  resolveVideoFolderLayout,
  sanitizePortableFileName,
  validateSafeVideoFolderForDeletion,
} from '../../src/server/mediaFiles.js';
import { systemClock } from '../../src/server/clock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { failFsCallFor } from '../helpers/fsFailure.js';

describe('Portable filename sanitization & VideoFolder layout', () => {
  it('removes Windows illegal characters, control chars, trailing dots/spaces, and avoids reserved names', () => {
    expect(sanitizePortableFileName('  How: To <Build> "AI" / Agents? *Yes* | Now...  ')).toBe(
      'How To Build AI Agents Yes Now',
    );
    expect(sanitizePortableFileName('Tab\tBell\u0007Del\u007fC1\u0085End')).toBe('Tab Bell Del C1 End');
    expect(sanitizePortableFileName('CON')).toBe('_CON');
    expect(sanitizePortableFileName('aux.txt')).toBe('_aux.txt');
    expect(sanitizePortableFileName('LPT1')).toBe('_LPT1');
    expect(sanitizePortableFileName('...:::???***...')).toBe('YouTube Video');
    expect(sanitizePortableFileName('   ', 'dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
  });

  it('caps excessively long titles cleanly without trailing dots or spaces', () => {
    const longTitle = `${'Very Long Video Title '.repeat(8)}End.`;
    const cleaned = sanitizePortableFileName(longTitle);
    expect(cleaned.length).toBeLessThanOrEqual(80);
    expect(cleaned.endsWith(' ')).toBe(false);
    expect(cleaned.endsWith('.')).toBe(false);
  });

  it('resolves isolated VideoFolder and subtitle paths under defaultDownloadDir', () => {
    const rootDir = path.resolve('D:/Downloads/BiReel');
    const layout = resolveVideoFolderLayout(rootDir, 'Intro: TypeScript / V2?', 'abcDEF12345', {
      id: 'manual:en-US',
      languageCode: 'en-US',
      languageName: '英语（美国） (en-US)',
      origin: 'manual',
      isChinese: false,
    });

    expect(layout.baseFileName).toBe('Intro TypeScript V2');
    expect(layout.videoFolder).toBe(path.join(rootDir, 'Intro TypeScript V2 [abcDEF12345]'));
    expect(layout.chineseSubtitlePath).toBe(
      path.join(layout.videoFolder, 'Intro TypeScript V2.srt'),
    );
    expect(layout.sourceSubtitlePath).toBe(
      path.join(layout.videoFolder, 'source', 'Intro TypeScript V2.en-US.srt'),
    );
    expect(layout.bilingualSubtitlePath).toBe(
      path.join(layout.videoFolder, 'Intro TypeScript V2.ass'),
    );
  });
});

describe('Safe VideoFolder deletion path validation', () => {
  it('accepts a valid BiReel VideoFolder and rejects roots, relative paths, parent/protected dirs, and mismatched folder names', () => {
    const downloadDir = path.resolve(os.tmpdir(), 'bireel-safe-downloads');
    const dataDir = path.resolve(os.tmpdir(), 'bireel-safe-appdata');
    const validFolder = path.join(downloadDir, 'Demo Video [abc12345678]');

    const ok = validateSafeVideoFolderForDeletion(validFolder, {
      videoId: 'abc12345678',
      defaultDownloadDir: downloadDir,
      dataDir,
    });
    expect(ok.safe).toBe(true);
    expect(ok.resolvedPath).toBe(path.resolve(validFolder));

    const rootDir = path.parse(downloadDir).root;
    expect(
      validateSafeVideoFolderForDeletion(rootDir, {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion('relative/folder [abc12345678]', {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion(downloadDir, {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion(os.homedir(), {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);

    expect(
      validateSafeVideoFolderForDeletion(path.join(downloadDir, 'Wrong Name [other999999]'), {
        videoId: 'abc12345678',
        defaultDownloadDir: downloadDir,
        dataDir,
      }).safe,
    ).toBe(false);
  });

  it('rejects a folder that is an ancestor of a protected dir differing only by case', () => {
    const downloadDir = path.resolve(os.tmpdir(), 'bireel-case-downloads');
    const candidate = path.join(downloadDir, 'demo video [abc12345678]');
    const dataDir = path.join(downloadDir, 'Demo Video [abc12345678]', 'appdata');

    const result = validateSafeVideoFolderForDeletion(candidate, {
      videoId: 'abc12345678',
      defaultDownloadDir: downloadDir,
      dataDir,
    });
    expect(result.safe).toBe(false);
  });

  it("protects the host's working directory and its ancestors", () => {
    const downloadDir = path.resolve(os.tmpdir(), 'bireel-cwd-downloads');
    const candidate = path.join(downloadDir, 'Demo Video [abc12345678]');
    const host = createFakeHostPlatform(process.platform === 'win32' ? 'win32' : 'linux', {
      cwd: path.join(candidate, 'project'),
    });

    const result = validateSafeVideoFolderForDeletion(candidate, {
      videoId: 'abc12345678',
      defaultDownloadDir: downloadDir,
      hostPlatform: host,
    });
    expect(result.safe).toBe(false);
  });
});

describe('yt-dlp .part cleanup', () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (tempRoots.length > 0) {
      const root = tempRoots.pop();
      if (root) await fs.rm(root, { recursive: true, force: true });
    }
  });

  async function makeVideoFolder(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-part-'));
    tempRoots.push(root);
    return root;
  }

  it('warns about an unexpected per-entry error and still removes the other .part files', async () => {
    const videoFolder = await makeVideoFolder();
    const broken = path.join(videoFolder, 'broken.mp4.part');
    const first = path.join(videoFolder, 'video.f137.mp4.part');
    const fragment = path.join(videoFolder, 'video.f140.m4a.part-frag3');
    for (const file of [broken, first, fragment]) {
      await fs.writeFile(file, 'partial', 'utf8');
    }
    failFsCallFor('lstat', broken, 'EIO');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cleanupPartFiles(videoFolder, systemClock)).resolves.toBe(2);

    await expect(fs.readdir(videoFolder)).resolves.toEqual(['broken.mp4.part']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*broken\.mp4\.part.*EIO/);
  });

  it('cleans up quietly when the folder or an entry has already vanished', async () => {
    const videoFolder = await makeVideoFolder();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cleanupPartFiles(path.join(videoFolder, 'missing'), systemClock)).resolves.toBe(0);

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns and gives up when the folder cannot be listed for an unexpected reason', async () => {
    const videoFolder = await makeVideoFolder();
    failFsCallFor('readdir', videoFolder, 'EACCES');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cleanupPartFiles(videoFolder, systemClock)).resolves.toBe(0);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*EACCES/);
  });
});
