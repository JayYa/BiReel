import { describe, expect, it } from 'vitest';
import {
  buildYtDlpCookieArgs,
  diagnoseCookieTestError,
  sanitizeCookieFileName,
  validateCookiesTxtContent,
} from '../../src/server/cookies.js';
import {
  buildYtDlpCookiesTestArgs,
  buildYtDlpDownloadArgs,
  buildYtDlpInspectArgs,
} from '../../src/server/hostAdapter.js';

describe('CookieSource pure helpers', () => {
  it('builds yt-dlp cookie args for none, browser, and file modes', () => {
    const managedPath = 'C:\\Users\\Demo\\AppData\\Roaming\\BiReel\\cookies.txt';

    expect(buildYtDlpCookieArgs({ mode: 'none' }, managedPath)).toEqual([]);
    expect(buildYtDlpCookieArgs({ mode: 'browser', browser: 'edge' }, managedPath)).toEqual([
      '--cookies-from-browser',
      'edge',
    ]);
    expect(
      buildYtDlpCookieArgs(
        {
          mode: 'file',
          fileName: 'youtube-cookies.txt',
          uploadedAt: '2026-11-26T10:00:00.000Z',
        },
        managedPath,
      ),
    ).toEqual(['--cookies', managedPath]);
  });

  it('wires cookieArgs into inspect, testCookies, and download yt-dlp command builders', () => {
    const browserArgs = ['--cookies-from-browser', 'firefox'];
    const fileArgs = ['--cookies', 'D:\\data\\cookies.txt'];

    expect(
      buildYtDlpInspectArgs({
        url: 'https://www.youtube.com/watch?v=abc123',
        cookieArgs: browserArgs,
      }),
    ).toEqual([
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
      }),
    ).toContain('--cookies');
    expect(
      buildYtDlpCookiesTestArgs({
        cookieArgs: fileArgs,
      }),
    ).toContain('D:\\data\\cookies.txt');

    expect(
      buildYtDlpDownloadArgs({
        args: ['-f', 'bestvideo+bestaudio', 'https://www.youtube.com/watch?v=abc123'],
        ffmpegPath: 'D:\\Tools\\ffmpeg.exe',
        cookieArgs: fileArgs,
      }),
    ).toEqual([
      '--ffmpeg-location',
      'D:\\Tools\\ffmpeg.exe',
      '--cookies',
      'D:\\data\\cookies.txt',
      '-f',
      'bestvideo+bestaudio',
      '--',
      'https://www.youtube.com/watch?v=abc123',
    ]);

    expect(
      buildYtDlpDownloadArgs({
        args: ['-f', 'best', 'https://www.youtube.com/watch?v=abc123'],
        cookieArgs: [],
      }),
    ).toEqual(['-f', 'best', '--', 'https://www.youtube.com/watch?v=abc123']);
  });

  it('validates Netscape cookies.txt format and rejects empty or invalid content', () => {
    const validNetscape = [
      '# Netscape HTTP Cookie File',
      '# https://curl.se/docs/http-cookies.html',
      '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tabcdef123456',
      '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tHSID\txyz789',
    ].join('\n');

    expect(validateCookiesTxtContent(validNetscape)).toEqual({ valid: true });
    expect(validateCookiesTxtContent('   \n\t  ').valid).toBe(false);
    expect(validateCookiesTxtContent('# Netscape HTTP Cookie File\n# only comments').valid).toBe(
      false,
    );
    expect(validateCookiesTxtContent('{"cookies": []}').valid).toBe(false);
  });

  it('sanitizes uploaded cookie filenames against path traversal', () => {
    expect(sanitizeCookieFileName('../../secret/my-cookies.txt')).toBe('my-cookies.txt');
    expect(sanitizeCookieFileName('C:\\Users\\Alice\\Desktop\\yt.txt')).toBe('yt.txt');
    expect(sanitizeCookieFileName('   ')).toBe('cookies.txt');
    expect(sanitizeCookieFileName('my\u0000coo\u007fkies\u009f.txt')).toBe('mycookies.txt');
  });

  it('diagnoses Windows browser lock and App-Bound Encryption errors with Chinese guidance to upload cookies.txt', () => {
    const dpapiDiag = diagnoseCookieTestError(
      'ERROR: Failed to decrypt with DPAPI. Chrome v127+ uses App-Bound Encryption.',
      { mode: 'browser', browser: 'chrome' },
    );
    expect(dpapiDiag.errorKind).toBe('browser_locked_or_encrypted');
    expect(dpapiDiag.message).toMatch(/加密|占用|锁定/);
    expect(dpapiDiag.hint).toContain('cookies.txt');

    const lockDiag = diagnoseCookieTestError(
      'ERROR: Could not copy Edge cookie database. [Errno 13] Permission denied',
      { mode: 'browser', browser: 'edge' },
    );
    expect(lockDiag.errorKind).toBe('browser_locked_or_encrypted');
    expect(lockDiag.hint).toContain('cookies.txt');

    const botDiag = diagnoseCookieTestError(
      "ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm you're not a bot.",
      { mode: 'file', fileName: 'cookies.txt', uploadedAt: '2026-11-26T10:00:00.000Z' },
    );
    expect(botDiag.errorKind).toBe('cookies_invalid_or_expired');
    expect(botDiag.message).toMatch(/失效|过期|无效|人机/);
  });
});
