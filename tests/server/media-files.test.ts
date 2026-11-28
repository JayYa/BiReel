import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupPartFiles,
  normalizeSubtitleToSrt,
  parseYtDlpProgressLine,
  resolveVideoFolderLayout,
  sanitizePortableFileName,
  validateSafeVideoFolderForDeletion,
} from '../../src/server/mediaFiles.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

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

describe('Subtitle normalization to SRT', () => {
  it('converts WebVTT with headers, NOTE blocks, cue settings, inline timestamps, and HTML entities into canonical SRT', () => {
    const rawVtt = [
      '\uFEFFWEBVTT',
      'Kind: captions',
      'Language: en',
      '',
      'NOTE This is a comment block',
      'that spans two lines',
      '',
      '00:01.250 --> 00:04.500 align:start position:0%',
      '<c>Hello</c><00:00:02.000><c> &amp; welcome</c>',
      'Second line &lt;test&gt;',
      '',
      '01:02:03.400 --> 01:02:05.800',
      '<i>Final cue</i>',
      '',
    ].join('\r\n');

    const srt = normalizeSubtitleToSrt(rawVtt);
    expect(srt).toBe(
      [
        '1',
        '00:00:01,250 --> 00:00:04,500',
        'Hello & welcome',
        'Second line <test>',
        '',
        '2',
        '01:02:03,400 --> 01:02:05,800',
        'Final cue',
        '',
      ].join('\n'),
    );
  });

  it('normalizes existing SRT files with clean sequential numbering and LF line endings', () => {
    const rawSrt = '\uFEFF10\r\n00:00:01,000 --> 00:00:03,000\r\n你好，世界\r\n\r\n20\r\n00:00:04,500 --> 00:00:06,200\r\n第二句\r\n';
    expect(normalizeSubtitleToSrt(rawSrt)).toBe(
      [
        '1',
        '00:00:01,000 --> 00:00:03,000',
        '你好，世界',
        '',
        '2',
        '00:00:04,500 --> 00:00:06,200',
        '第二句',
        '',
      ].join('\n'),
    );
  });
});

describe('yt-dlp progress line parser', () => {
  it('extracts percent, total size, speed, and ETA from standard download progress lines', () => {
    const parsed = parseYtDlpProgressLine(
      '[download]  42.3% of ~120.50MiB at    3.45MiB/s ETA 00:20',
    );
    expect(parsed).toEqual({
      percent: 42.3,
      totalSizeText: '~120.50MiB',
      speedText: '3.45MiB/s',
      etaText: '00:20',
      rawLine: '[download]  42.3% of ~120.50MiB at    3.45MiB/s ETA 00:20',
    });
  });

  it('extracts completion line and ignores non-progress lines', () => {
    const done = parseYtDlpProgressLine('[download] 100% of 85.10MiB in 00:00:12 at 7.09MiB/s');
    expect(done).toMatchObject({
      percent: 100,
      totalSizeText: '85.10MiB',
      speedText: '7.09MiB/s',
    });

    expect(parseYtDlpProgressLine('[Merger] Merging formats into "video.mp4"')).toBeNull();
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
      await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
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
    const realLstat = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation(((target: Parameters<typeof fs.lstat>[0], options?: unknown) => {
      if (String(target) === broken) {
        return Promise.reject(Object.assign(new Error(`EIO: i/o error, lstat '${broken}'`), { code: 'EIO' }));
      }
      return realLstat(target, options as never);
    }) as typeof fs.lstat);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cleanupPartFiles(videoFolder)).resolves.toBe(2);

    await expect(fs.readdir(videoFolder)).resolves.toEqual(['broken.mp4.part']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/^\[BiReel\].*broken\.mp4\.part.*EIO/);
  });

  it('cleans up quietly when the folder or an entry has already vanished', async () => {
    const videoFolder = await makeVideoFolder();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cleanupPartFiles(path.join(videoFolder, 'missing'))).resolves.toBe(0);

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns and gives up when the folder cannot be listed for an unexpected reason', async () => {
    const videoFolder = await makeVideoFolder();
    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(((target: Parameters<typeof fs.readdir>[0], options?: unknown) => {
      if (String(target) === videoFolder) {
        return Promise.reject(Object.assign(new Error(`EACCES: permission denied, scandir '${videoFolder}'`), { code: 'EACCES' }));
      }
      return realReaddir(target, options as never);
    }) as typeof fs.readdir);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(cleanupPartFiles(videoFolder)).resolves.toBe(0);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/^\[BiReel\].*EACCES/);
  });
});
