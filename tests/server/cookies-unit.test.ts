import { describe, expect, it } from 'vitest';
import { buildYtDlpDownloadArgs } from '../../src/server/hostAdapter.js';

const NODE = '/usr/local/bin/node';

describe('CookieSource pure helpers', () => {
  it('wires cookieArgs into the download yt-dlp command builder', () => {
    const fileArgs = ['--cookies', 'D:\\data\\synced-cookies.txt'];

    expect(
      buildYtDlpDownloadArgs({
        args: ['-f', 'bestvideo+bestaudio', 'https://www.youtube.com/watch?v=abc123'],
        ffmpegPath: 'D:\\Tools\\ffmpeg.exe',
        cookieArgs: fileArgs,
        nodeExecutable: NODE,
      }),
    ).toEqual([
      '--js-runtimes',
      `node:${NODE}`,
      '--ffmpeg-location',
      'D:\\Tools\\ffmpeg.exe',
      '--cookies',
      'D:\\data\\synced-cookies.txt',
      '-f',
      'bestvideo+bestaudio',
      '--',
      'https://www.youtube.com/watch?v=abc123',
    ]);

    expect(
      buildYtDlpDownloadArgs({
        args: ['-f', 'best', 'https://www.youtube.com/watch?v=abc123'],
        cookieArgs: [],
        nodeExecutable: NODE,
      }),
    ).toEqual([
      '--js-runtimes',
      `node:${NODE}`,
      '-f',
      'best',
      '--',
      'https://www.youtube.com/watch?v=abc123',
    ]);
  });
});
