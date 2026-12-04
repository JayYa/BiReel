import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceSubtitleMissingError, type VideoFolder } from '../../src/server/videoFolder/index.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { makeFixture, removeTempRoots, type Fixture } from '../helpers/videoFolderFixture.js';

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempRoots();
});

describe('writeBilingual', () => {
  it('creates the Video Folder when it has vanished', async () => {
    const fx = await makeFixture();

    await fx.folder.writeBilingual('ass');

    await expect(fx.listing()).resolves.toEqual(['Demo Video.ass']);
  });

  it('retries removing a root .srt held by a Windows file lock', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.srt', 'old chinese');
    failFsCallFor('rm', fx.file('Demo Video.srt'), 'EBUSY', { times: 1 });

    await expect(fx.folder.writeBilingual('ass')).resolves.toBe(fx.file('Demo Video.ass'));
    await expect(fx.listing()).resolves.toEqual(['Demo Video.ass']);
  });
});

describe('exists', () => {
  it('reports whether the Video Folder is a directory on disk, not counting a file at its path', async () => {
    const missing = await makeFixture();
    const fileAtPath = await makeFixture();
    await fs.mkdir(path.dirname(fileAtPath.dir), { recursive: true });
    await fs.writeFile(fileAtPath.dir, 'not a folder', 'utf8');
    const directory = await makeFixture();
    await directory.write('Demo Video.mp4');

    const exists = {
      missing: await missing.folder.exists(),
      fileAtPath: await fileAtPath.folder.exists(),
      directory: await directory.folder.exists(),
    };

    expect(exists).toEqual({ missing: false, fileAtPath: false, directory: true });
  });
});

describe('Source Subtitle', () => {
  function withSourceSubtitle(fx: Fixture, sourceSubtitlePath: string | null): VideoFolder {
    return fx.videos.at({ videoFolder: fx.dir, baseFileName: fx.base, sourceSubtitlePath });
  }

  it('reads the recorded Source Subtitle', async () => {
    const fx = await makeFixture();
    await fx.write('source/Demo Video.en.srt', '1\n00:00:01,000 --> 00:00:02,000\nHello\n');
    const folder = withSourceSubtitle(fx, fx.file('source/Demo Video.en.srt'));

    await expect(folder.hasSourceSubtitle()).resolves.toBe(true);
    await expect(folder.readSourceSubtitle()).resolves.toBe('1\n00:00:01,000 --> 00:00:02,000\nHello\n');
  });

  it('has no Source Subtitle when none is recorded, or the recorded one is missing, empty or a directory', async () => {
    const fx = await makeFixture();
    await fx.write('source/Demo Video.en.srt', '');
    await fx.write('source/Demo Video.de.srt', 'stray');

    await expect(withSourceSubtitle(fx, null).hasSourceSubtitle()).resolves.toBe(false);
    await expect(withSourceSubtitle(fx, fx.file('source/Demo Video.fr.srt')).hasSourceSubtitle()).resolves.toBe(false);
    await expect(withSourceSubtitle(fx, fx.file('source/Demo Video.en.srt')).hasSourceSubtitle()).resolves.toBe(false);
    await expect(withSourceSubtitle(fx, fx.file('source')).hasSourceSubtitle()).resolves.toBe(false);
  });

  it('fails to read a Source Subtitle that is not recorded or missing on disk', async () => {
    const fx = await makeFixture();
    await fx.write('source/Demo Video.de.srt', 'stray');

    await expect(withSourceSubtitle(fx, null).readSourceSubtitle()).rejects.toBeInstanceOf(SourceSubtitleMissingError);
    await expect(
      withSourceSubtitle(fx, fx.file('source/Demo Video.fr.srt')).readSourceSubtitle(),
    ).rejects.toBeInstanceOf(SourceSubtitleMissingError);
  });
});
