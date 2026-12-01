import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SubtitleTrack } from '../../src/shared/types.js';
import {
  createVideoFolders,
  type VideoFolder,
  type VideoFolders,
} from '../../src/server/videoFolder/index.js';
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

function makeVideoFolders(clock = systemClock): VideoFolders {
  return createVideoFolders({
    clock,
    host: createFakeHostPlatform(process.platform === 'win32' ? 'win32' : 'linux'),
    dataDir: path.join(os.tmpdir(), 'bireel-video-folder-data'),
  });
}

describe('locate', () => {
  it('names the Video Folder `<title> [<videoId>]` under the download dir with a portable base file name', () => {
    const rootDir = path.resolve('D:/Downloads/BiReel');

    expect(
      makeVideoFolders().locate(rootDir, { title: 'Intro: TypeScript / V2?', videoId: 'abcDEF12345' }),
    ).toEqual({
      videoFolder: path.join(rootDir, 'Intro TypeScript V2 [abcDEF12345]'),
      baseFileName: 'Intro TypeScript V2',
    });
  });

  it('removes Windows illegal characters, control chars, trailing dots/spaces, and avoids reserved names', () => {
    const baseOf = (title: string, videoId = 'abcDEF12345') =>
      makeVideoFolders().locate('/downloads', { title, videoId }).baseFileName;

    expect(baseOf('  How: To <Build> "AI" / Agents? *Yes* | Now...  ')).toBe(
      'How To Build AI Agents Yes Now',
    );
    expect(baseOf('Tab\tBell\u0007Del\u007fC1\u0085End')).toBe('Tab Bell Del C1 End');
    expect(baseOf('back\\slash')).toBe('back slash');
    expect(baseOf('CON')).toBe('_CON');
    expect(baseOf('aux.txt')).toBe('_aux.txt');
    expect(baseOf('LPT1')).toBe('_LPT1');
    expect(baseOf('...:::???***...')).toBe('abcDEF12345');
    expect(baseOf('   ', 'dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
  });

  it('caps excessively long titles cleanly without trailing dots or spaces', () => {
    const { baseFileName } = makeVideoFolders().locate('/downloads', {
      title: `${'Very Long Video Title '.repeat(8)}End.`,
      videoId: 'abcDEF12345',
    });
    expect(baseFileName.length).toBeLessThanOrEqual(80);
    expect(baseFileName.endsWith(' ')).toBe(false);
    expect(baseFileName.endsWith('.')).toBe(false);
  });

  it('strips unsafe characters from the video id and falls back to `video`', () => {
    const videos = makeVideoFolders();
    expect(path.basename(videos.locate('/d', { title: 'T', videoId: ' ab/c..d ' }).videoFolder)).toBe(
      'T [abcd]',
    );
    expect(path.basename(videos.locate('/d', { title: '', videoId: '../' }).videoFolder)).toBe(
      'video [video]',
    );
  });
});

const ZH_TRACK: SubtitleTrack = {
  id: 'manual:zh-Hans',
  languageCode: 'zh-Hans',
  languageName: '中文（简体）',
  origin: 'manual',
  isChinese: true,
};

const EN_TRACK: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语',
  origin: 'manual',
  isChinese: false,
};

interface Fixture {
  videos: VideoFolders;
  folder: VideoFolder;
  dir: string;
  base: string;
  file(name: string): string;
  write(name: string, content?: string): Promise<void>;
  listing(): Promise<string[]>;
}

async function makeFixture(clock: Clock = systemClock): Promise<Fixture> {
  const downloadDir = await makeDownloadDir();
  const videos = makeVideoFolders(clock);
  const location = videos.locate(downloadDir, { title: 'Demo Video', videoId: 'abc12345678' });
  const file = (name: string) => path.join(location.videoFolder, name);
  return {
    videos,
    folder: videos.at(location),
    dir: location.videoFolder,
    base: location.baseFileName,
    file,
    async write(name, content = name) {
      await fs.mkdir(path.dirname(file(name)), { recursive: true });
      await fs.writeFile(file(name), content, 'utf8');
    },
    async listing() {
      const entries = await fs.readdir(location.videoFolder, { recursive: true });
      return entries.map((entry) => entry.split(path.sep).join('/')).sort();
    },
  };
}

function writingInto(
  files: Record<string, string>,
): (target: { outputDir: string; baseFileName: string }) => Promise<'downloaded'> {
  return async ({ outputDir }) => {
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(outputDir, name), content, 'utf8');
    }
    return 'downloaded';
  };
}

describe('receiveDownload', () => {
  it('without a Subtitle Track keeps only the video and clears stale root subtitles', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.srt', 'old chinese');
    await fx.write('Demo Video.ass', 'old bilingual');

    const outcome = await fx.folder.receiveDownload(
      null,
      writingInto({ 'Demo Video.mp4': 'video', 'Demo Video.en.vtt': 'stray' }),
    );

    expect(outcome).toEqual({
      kind: 'no_subtitle',
      videoFolder: fx.dir,
      baseFileName: 'Demo Video',
      videoFilePath: fx.file('Demo Video.mp4'),
    });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4']);
  });

  it('with a Chinese Subtitle Track writes the normalized root .srt and clears the old .ass and intermediates', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.ass', 'old bilingual');
    await fx.write('Demo Video.srt', 'old chinese');

    const outcome = await fx.folder.receiveDownload(
      ZH_TRACK,
      writingInto({
        'Demo Video.mp4': 'video',
        'Demo Video.zh-Hans.vtt': 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n你好\n',
        'Demo Video.en.vtt': 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n',
      }),
    );

    expect(outcome).toEqual({
      kind: 'chinese',
      videoFolder: fx.dir,
      baseFileName: 'Demo Video',
      videoFilePath: fx.file('Demo Video.mp4'),
      chineseSubtitlePath: fx.file('Demo Video.srt'),
    });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4', 'Demo Video.srt']);
    await expect(fs.readFile(fx.file('Demo Video.srt'), 'utf8')).resolves.toBe(
      '1\n00:00:01,000 --> 00:00:02,000\n你好\n',
    );
  });

  it('with another Subtitle Track puts the Source Subtitle in source/ and clears root .srt and .ass', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.srt', 'old chinese');
    await fx.write('Demo Video.ass', 'old bilingual');
    await fx.write('source/Demo Video.en.srt', 'old source');

    const outcome = await fx.folder.receiveDownload(
      EN_TRACK,
      writingInto({
        'Demo Video.mp4': 'video',
        'Demo Video.en.srt': '1\n00:00:01,000 --> 00:00:02,000\nHello\n',
      }),
    );

    expect(outcome).toEqual({
      kind: 'source_subtitle',
      videoFolder: fx.dir,
      baseFileName: 'Demo Video',
      videoFilePath: fx.file('Demo Video.mp4'),
      sourceSubtitlePath: fx.file('source/Demo Video.en.srt'),
    });
    await expect(fx.listing()).resolves.toEqual([
      'Demo Video.mp4',
      'source',
      'source/Demo Video.en.srt',
    ]);
    await expect(fs.readFile(fx.file('source/Demo Video.en.srt'), 'utf8')).resolves.toBe(
      '1\n00:00:01,000 --> 00:00:02,000\nHello\n',
    );
  });

  it('removes intermediate subtitles left by an earlier run before downloading', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.en-GB.srt', 'stale from earlier run');

    const outcome = await fx.folder.receiveDownload(EN_TRACK, writingInto({ 'Demo Video.mp4': 'video' }));

    expect(outcome).toMatchObject({
      kind: 'failed',
      errorMessage: '未找到下载的字幕文件（en），请重试或更换字幕轨道。',
    });
  });

  it('prefers .srt over .vtt and an exact language code over a prefix match', async () => {
    const fx = await makeFixture();
    const cue = (text: string) => `1\n00:00:01,000 --> 00:00:02,000\n${text}\n`;

    await fx.folder.receiveDownload(
      EN_TRACK,
      writingInto({
        'Demo Video.mp4': 'video',
        'Demo Video.en.vtt': `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nexact vtt\n`,
        'Demo Video.en.srt': cue('exact srt'),
        'Demo Video.en-US.srt': cue('prefix srt'),
      }),
    );
    await expect(fs.readFile(fx.file('source/Demo Video.en.srt'), 'utf8')).resolves.toBe(
      cue('exact srt'),
    );

    await fx.folder.receiveDownload(
      EN_TRACK,
      writingInto({
        'Demo Video.mp4': 'video',
        'Demo Video.fr.srt': cue('other language'),
        'Demo Video.en-US.vtt': `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nprefix vtt\n`,
      }),
    );
    await expect(fs.readFile(fx.file('source/Demo Video.en.srt'), 'utf8')).resolves.toBe(
      cue('prefix vtt'),
    );
  });

  it('falls back to any downloaded subtitle when no language code matches', async () => {
    const fx = await makeFixture();

    const outcome = await fx.folder.receiveDownload(
      EN_TRACK,
      writingInto({
        'Demo Video.mp4': 'video',
        'Demo Video.de.srt': '1\n00:00:01,000 --> 00:00:02,000\nHallo\n',
      }),
    );

    expect(outcome).toMatchObject({ kind: 'source_subtitle' });
    await expect(fx.listing()).resolves.toEqual([
      'Demo Video.mp4',
      'source',
      'source/Demo Video.en.srt',
    ]);
  });

  it('replaces the old container when a re-download produces a different one', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.mkv', 'old mkv');

    const outcome = await fx.folder.receiveDownload(null, writingInto({ 'Demo Video.mp4': 'new mp4' }));

    expect(outcome).toMatchObject({ kind: 'no_subtitle', videoFilePath: fx.file('Demo Video.mp4') });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4']);
  });

  it('picks a newly created video over an updated one, and an updated one over an untouched one', async () => {
    const fx = await makeFixture();
    const past = new Date(Date.UTC(2020, 0, 1));
    await fx.write('Demo Video.mp4', 'old mp4');
    await fx.write('Demo Video.mkv', 'old mkv');
    await fs.utimes(fx.file('Demo Video.mp4'), past, past);
    await fs.utimes(fx.file('Demo Video.mkv'), past, past);

    const updatedOnly = await fx.folder.receiveDownload(null, writingInto({ 'Demo Video.mkv': 'new mkv' }));
    expect(updatedOnly).toMatchObject({ videoFilePath: fx.file('Demo Video.mkv') });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mkv']);

    await fs.utimes(fx.file('Demo Video.mkv'), past, past);
    const createdBeatsUpdated = await fx.folder.receiveDownload(
      null,
      writingInto({ 'Demo Video.mkv': 'newer mkv', 'Demo Video.webm': 'new webm' }),
    );
    expect(createdBeatsUpdated).toMatchObject({ videoFilePath: fx.file('Demo Video.webm') });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.webm']);

    const untouched = await fx.folder.receiveDownload(null, writingInto({}));
    expect(untouched).toMatchObject({ videoFilePath: fx.file('Demo Video.webm') });
  });

  it('prefers .mp4, then .mkv, among videos created by the same download', async () => {
    const fx = await makeFixture();

    const outcome = await fx.folder.receiveDownload(
      null,
      writingInto({ 'Demo Video.webm': 'w', 'Demo Video.mkv': 'k', 'Demo Video.mp4': 'm' }),
    );

    expect(outcome).toMatchObject({ videoFilePath: fx.file('Demo Video.mp4') });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4']);
  });

  it('fails when the download produced no video', async () => {
    const fx = await makeFixture();

    const outcome = await fx.folder.receiveDownload(null, writingInto({ 'Other.mp4': 'not ours' }));

    expect(outcome).toEqual({
      kind: 'failed',
      errorMessage: '下载进程已结束，但未在目标目录中找到生成的视频文件（.mp4 / .mkv）。',
      produced: null,
    });
  });

  it('fails with the produced video when the subtitle is missing', async () => {
    const fx = await makeFixture();

    const outcome = await fx.folder.receiveDownload(ZH_TRACK, writingInto({ 'Demo Video.mp4': 'video' }));

    expect(outcome).toEqual({
      kind: 'failed',
      errorMessage: '未找到下载的字幕文件（zh-Hans），请重试或更换字幕轨道。',
      produced: {
        videoFolder: fx.dir,
        baseFileName: 'Demo Video',
        videoFilePath: fx.file('Demo Video.mp4'),
      },
    });
  });

  it('leaves files untouched when the download reports it stopped', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.mkv', 'old mkv');
    await fx.write('Demo Video.ass', 'old bilingual');

    const outcome = await fx.folder.receiveDownload(null, async ({ outputDir, baseFileName }) => {
      await fs.writeFile(path.join(outputDir, `${baseFileName}.mp4`), 'new mp4', 'utf8');
      return 'stopped';
    });

    expect(outcome).toEqual({ kind: 'stopped' });
    await expect(fx.listing()).resolves.toEqual([
      'Demo Video.ass',
      'Demo Video.mkv',
      'Demo Video.mp4',
    ]);
  });

  it('retries removing a subtitle held by a Windows file lock', async () => {
    const clock = createFakeClock();
    const fx = await makeFixture(clock);
    await fx.write('Demo Video.srt', 'old chinese');
    failFsCallFor('rm', fx.file('Demo Video.srt'), 'EBUSY', { times: 2 });

    const received = fx.folder.receiveDownload(null, writingInto({ 'Demo Video.mp4': 'video' }));
    await clock.waitForTimer(30);
    await clock.advance(30);
    await clock.waitForTimer(60);
    await clock.advance(60);

    await expect(received).resolves.toMatchObject({ kind: 'no_subtitle' });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4']);
  });

  it('gives up on a file that stays locked and still settles the download', async () => {
    const clock = createFakeClock();
    const fx = await makeFixture(clock);
    await fx.write('Demo Video.srt', 'old chinese');
    failFsCallFor('rm', fx.file('Demo Video.srt'), 'EPERM');

    const received = fx.folder.receiveDownload(null, writingInto({ 'Demo Video.mp4': 'video' }));
    for (const delay of [30, 60, 90, 120]) {
      await clock.waitForTimer(delay);
      await clock.advance(delay);
    }

    await expect(received).resolves.toMatchObject({ kind: 'no_subtitle' });
    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4', 'Demo Video.srt']);
  });
});

describe('cleanupPartials', () => {
  it('removes yt-dlp .part and .part-fragN files from the root and source/ only', async () => {
    const fx = await makeFixture();
    await fx.write('Demo Video.f137.mp4.part');
    await fx.write('Demo Video.f251.webm.part-Frag3');
    await fx.write('source/Demo Video.en.vtt.part');
    await fx.write('Demo Video.mp4');
    await fx.write('notes.part.txt');

    await expect(fx.folder.cleanupPartials()).resolves.toBe(3);

    await expect(fx.listing()).resolves.toEqual(['Demo Video.mp4', 'notes.part.txt', 'source']);
  });

  it('warns about an unexpected per-entry error and still removes the other .part files', async () => {
    const fx = await makeFixture();
    await fx.write('broken.mp4.part');
    await fx.write('video.f137.mp4.part');
    await fx.write('video.f140.m4a.part-frag3');
    failFsCallFor('lstat', fx.file('broken.mp4.part'), 'EIO');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fx.folder.cleanupPartials()).resolves.toBe(2);

    await expect(fx.listing()).resolves.toEqual(['broken.mp4.part']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*broken\.mp4\.part.*EIO/);
  });

  it('cleans up quietly when the folder has already vanished', async () => {
    const fx = await makeFixture();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fx.folder.cleanupPartials()).resolves.toBe(0);

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns and gives up when the folder cannot be listed for an unexpected reason', async () => {
    const fx = await makeFixture();
    await fx.write('video.mp4.part');
    failFsCallFor('readdir', fx.dir, 'EACCES');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fx.folder.cleanupPartials()).resolves.toBe(0);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*EACCES/);
  });

  it('retries a .part file held by a Windows file lock', async () => {
    const clock = createFakeClock();
    const fx = await makeFixture(clock);
    await fx.write('video.mp4.part');
    failFsCallFor('rm', fx.file('video.mp4.part'), 'EBUSY', { times: 1 });

    const cleaned = fx.folder.cleanupPartials();
    await clock.waitForTimer(30);
    await clock.advance(30);

    await expect(cleaned).resolves.toBe(1);
    await expect(fx.listing()).resolves.toEqual([]);
  });
});
