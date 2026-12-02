import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceSubtitleMissingError, type VideoFolder } from '../../src/server/videoFolder/index.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { makeFixture, removeTempRoots, type Fixture } from '../helpers/videoFolderFixture.js';

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempRoots();
});

describe('writeBilingual', () => {
  it('writes the Bilingual Subtitle at the root, removes the root .srt, and returns the written path', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.mp4');
    await fx.write('Demo Video.srt', 'old chinese');
    await fx.write('source/Demo Video.en.srt', 'source');

    await expect(fx.folder.writeBilingual('[Script Info]\n')).resolves.toBe(fx.file('Demo Video.ass'));

    await expect(fx.listing()).resolves.toEqual([
      'Demo Video.ass',
      'Demo Video.mp4',
      'source',
      'source/Demo Video.en.srt',
    ]);
    await expect(fs.readFile(fx.file('Demo Video.ass'), 'utf8')).resolves.toBe('[Script Info]\n');
  });

  it('creates the Video Folder when it has vanished', async () => {
    const fx = await makeFixture();

    await fx.folder.writeBilingual('ass');

    await expect(fx.listing()).resolves.toEqual(['Demo Video.ass']);
  });

  it('retries removing a root .srt held by a Windows file lock', async () => {
    const clock = createFakeClock();
    const fx = await makeFixture(clock);
    await fx.write('Demo Video.srt', 'old chinese');
    failFsCallFor('rm', fx.file('Demo Video.srt'), 'EBUSY', { times: 1 });

    const written = fx.folder.writeBilingual('ass');
    await clock.waitForTimer(30);
    await clock.advance(30);

    await expect(written).resolves.toBe(fx.file('Demo Video.ass'));
    await expect(fx.listing()).resolves.toEqual(['Demo Video.ass']);
  });
});

describe('exists', () => {
  it('reports whether the Video Folder is a directory on disk', async () => {
    const fx = await makeFixture();
    await expect(fx.folder.exists()).resolves.toBe(false);

    await fx.write('Demo Video.mp4');
    await expect(fx.folder.exists()).resolves.toBe(true);
  });

  it('does not count a file sitting at the Video Folder path', async () => {
    const fx = await makeFixture();
    await fs.mkdir(path.dirname(fx.dir), { recursive: true });
    await fs.writeFile(fx.dir, 'not a folder', 'utf8');

    await expect(fx.folder.exists()).resolves.toBe(false);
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

  it('has no Source Subtitle when none is recorded, the file is missing, or it is empty', async () => {
    const fx = await makeFixture();
    await fx.write('source/Demo Video.en.srt', '');
    await fx.write('source/Demo Video.de.srt', 'stray');

    await expect(withSourceSubtitle(fx, null).hasSourceSubtitle()).resolves.toBe(false);
    await expect(fx.folder.hasSourceSubtitle()).resolves.toBe(false);
    await expect(withSourceSubtitle(fx, fx.file('source/Demo Video.fr.srt')).hasSourceSubtitle()).resolves.toBe(false);
    await expect(withSourceSubtitle(fx, fx.file('source/Demo Video.en.srt')).hasSourceSubtitle()).resolves.toBe(false);
    await expect(withSourceSubtitle(fx, fx.file('source')).hasSourceSubtitle()).resolves.toBe(false);
  });

  it('reports a missing Source Subtitle when none is recorded or the file is gone', async () => {
    const fx = await makeFixture();

    await expect(withSourceSubtitle(fx, null).readSourceSubtitle()).rejects.toBeInstanceOf(SourceSubtitleMissingError);
    await expect(
      withSourceSubtitle(fx, fx.file('source/Demo Video.fr.srt')).readSourceSubtitle(),
    ).rejects.toBeInstanceOf(SourceSubtitleMissingError);
  });
});
