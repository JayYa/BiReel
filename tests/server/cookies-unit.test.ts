import { describe, expect, it } from 'vitest';
import { diagnoseCookieTestError } from '../../src/server/cookies.js';
import {
  buildYtDlpCookiesTestArgs,
  buildYtDlpDownloadArgs,
  buildYtDlpInspectArgs,
} from '../../src/server/hostAdapter.js';

const NODE = '/usr/local/bin/node';

describe('CookieSource pure helpers', () => {
  it('wires cookieArgs into inspect, testCookies, and download yt-dlp command builders', () => {
    const browserArgs = ['--cookies-from-browser', 'firefox'];
    const fileArgs = ['--cookies', 'D:\\data\\synced-cookies.txt'];

    expect(
      buildYtDlpInspectArgs({
        url: 'https://www.youtube.com/watch?v=abc123',
        cookieArgs: browserArgs,
        nodeExecutable: NODE,
      }),
    ).toEqual([
      '--js-runtimes',
      `node:${NODE}`,
      '--no-playlist',
      '--dump-single-json',
      '--no-warnings',
      '--cookies-from-browser',
      'firefox',
      '--',
      'https://www.youtube.com/watch?v=abc123',
    ]);

    expect(
      buildYtDlpCookiesTestArgs({
        cookieArgs: fileArgs,
        nodeExecutable: NODE,
      }),
    ).toContain('--cookies');
    expect(
      buildYtDlpCookiesTestArgs({
        cookieArgs: fileArgs,
        nodeExecutable: NODE,
      }),
    ).toContain('D:\\data\\synced-cookies.txt');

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

  it('points Firefox lock errors and bot checks to extension sync', () => {
    const lockDiag = diagnoseCookieTestError('ERROR: database is locked', {
      mode: 'browser',
      browser: 'firefox',
    });
    expect(lockDiag.errorKind).toBe('browser_locked_or_encrypted');
    expect(lockDiag.message).toMatch(/Firefox.*占用|加密/);
    expect(lockDiag.hint).toContain('扩展同步');

    const notFoundDiag = diagnoseCookieTestError('ERROR: could not find firefox cookies database', {
      mode: 'browser',
      browser: 'firefox',
    });
    expect(notFoundDiag.errorKind).toBe('browser_not_found');
    expect(notFoundDiag.hint).toContain('扩展同步');

    const botDiag = diagnoseCookieTestError(
      "ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm you're not a bot.",
      { mode: 'extension' },
    );
    expect(botDiag.errorKind).toBe('cookies_invalid_or_expired');
    expect(botDiag.message).toMatch(/失效|过期|无效|人机/);
  });
});
