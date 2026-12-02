import { afterEach, describe, expect, it } from 'vitest';
import { YtDlpError } from '../../src/server/ytDlp/index.js';
import type { CookieSource, YtDlpFailure, YtDlpFailureKind } from '../../src/shared/types.js';
import type { FakeYtDlpHandler } from '../helpers/fakeYtDlp.js';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';
import { normalizeYouTubeUrl } from '../../src/server/sourceVideo.js';

const URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const VIDEO = normalizeYouTubeUrl(URL);
const UPGRADE_COMMAND = 'pip install -U "yt-dlp[default]"';

const BOT_CHECK =
  "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.";
const JS_WARNING = 'WARNING: [youtube] dQw4w9WgXcQ: n challenge solving failed: Some formats may be missing.';
const PAGE_RELOAD = 'ERROR: [youtube] dQw4w9WgXcQ: The page needs to be reloaded.';
const N_CHALLENGE = `${JS_WARNING} Ensure you have a supported JavaScript runtime and challenge solver script distribution installed.\nERROR: [youtube] dQw4w9WgXcQ: Requested format is not available.`;
const EJS_SKIPPED =
  'WARNING: [youtube] [jsc] Remote components challenge solver script (node) and NPM package (node) were skipped. These may be required to solve JS challenges.\nERROR: [youtube] dQw4w9WgXcQ: Requested format is not available.';
const PRIVATE_VIDEO =
  "ERROR: [youtube] dQw4w9WgXcQ: Private video. Sign in if you've been granted access to this video";
const MEMBERS_ONLY =
  'ERROR: [youtube] dQw4w9WgXcQ: Join this channel to get access to members-only content like this video, and other exclusive perks.';
const REMOVED = "ERROR: [youtube] dQw4w9WgXcQ: This video has been removed for violating YouTube's Terms of Service";
const UNAVAILABLE = 'ERROR: [youtube] dQw4w9WgXcQ: Video unavailable';
const NETWORK = 'ERROR: [youtube] dQw4w9WgXcQ: Unable to download webpage: <urlopen error timed out>';
const FIREFOX_LOCKED = 'ERROR: database is locked';

const NONE: CookieSource = { mode: 'none' };
const EXTENSION: CookieSource = { mode: 'extension' };
const FIREFOX: CookieSource = { mode: 'browser', browser: 'firefox' };

function failsWith(stderr: string): FakeYtDlpHandler {
  return () => ({ stderr: `${stderr}\n`, exitCode: 1 });
}

const missingExecutable: FakeYtDlpHandler = () => {
  throw Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' });
};

interface Expected {
  kind: YtDlpFailureKind;
  message: RegExp | string;
  hint?: RegExp | string;
  notHint?: RegExp | string;
  notMessage?: RegExp | string;
}

type Row = [name: string, cookieSource: CookieSource, handler: FakeYtDlpHandler, expected: Expected];

const ROWS: Row[] = [
  [
    'a missing yt-dlp, before anything yt-dlp could print',
    FIREFOX,
    missingExecutable,
    { kind: 'yt_dlp_missing', message: '未检测到 yt-dlp', hint: '自定义 yt-dlp 路径' },
  ],
  [
    'a bot check without cookies',
    NONE,
    failsWith(BOT_CHECK),
    {
      kind: 'login_required',
      message: '登录或人机验证',
      hint: '将 Cookie Source 设为「扩展同步」',
      notHint: '立即同步',
    },
  ],
  [
    'a bot check with expired Synced Cookies',
    EXTENSION,
    failsWith(BOT_CHECK),
    {
      kind: 'login_required',
      message: '登录或人机验证',
      hint: /重新登录 YouTube.*「立即同步」/,
      notHint: '设为「扩展同步」',
    },
  ],
  [
    'a bot check with Firefox cookies',
    FIREFOX,
    failsWith(BOT_CHECK),
    { kind: 'login_required', message: '登录或人机验证', hint: /Firefox.*登录 YouTube.*扩展同步/ },
  ],
  [
    'a bot check after a JS challenge warning',
    NONE,
    failsWith(`${JS_WARNING}\n${BOT_CHECK}`),
    { kind: 'login_required', message: '登录或人机验证', notHint: UPGRADE_COMMAND },
  ],
  [
    'a locked Firefox cookie database',
    FIREFOX,
    failsWith(FIREFOX_LOCKED),
    { kind: 'browser_locked_or_encrypted', message: /无法读取 .*Firefox 的 Cookies/, hint: '关闭该浏览器' },
  ],
  [
    'a locked database message when no browser cookies are read',
    NONE,
    failsWith(FIREFOX_LOCKED),
    { kind: 'unknown', message: '解析视频失败：ERROR: database is locked' },
  ],
  [
    'a private video',
    EXTENSION,
    failsWith(PRIVATE_VIDEO),
    { kind: 'video_unavailable', message: '无法访问该视频', notMessage: 'Cookie' },
  ],
  ['a members-only video', NONE, failsWith(MEMBERS_ONLY), { kind: 'video_unavailable', message: '无法访问该视频' }],
  ['a removed video', NONE, failsWith(REMOVED), { kind: 'video_unavailable', message: '无法访问该视频' }],
  ['an unavailable video', NONE, failsWith(UNAVAILABLE), { kind: 'video_unavailable', message: '无法访问该视频' }],
  [
    'a private video after a JS challenge warning',
    NONE,
    failsWith(`${JS_WARNING}\n${PRIVATE_VIDEO}`),
    { kind: 'video_unavailable', message: '私享视频', notHint: UPGRADE_COMMAND },
  ],
  [
    'YouTube asking for a page reload',
    NONE,
    failsWith(PAGE_RELOAD),
    { kind: 'js_challenge_unsolved', message: 'JS 挑战', hint: UPGRADE_COMMAND },
  ],
  [
    'an unsolved n challenge',
    NONE,
    failsWith(N_CHALLENGE),
    { kind: 'js_challenge_unsolved', message: 'JS 挑战', hint: UPGRADE_COMMAND },
  ],
  [
    'a skipped EJS solver script',
    NONE,
    failsWith(EJS_SKIPPED),
    { kind: 'js_challenge_unsolved', message: 'JS 挑战', hint: UPGRADE_COMMAND },
  ],
  [
    'a network failure after a JS challenge warning',
    NONE,
    failsWith(`${JS_WARNING}\n${NETWORK}`),
    { kind: 'unknown', message: `解析视频失败：${NETWORK}` },
  ],
  [
    'a [debug] line naming yt-dlp-ejs',
    NONE,
    failsWith(`[debug] Optional libraries: yt-dlp-ejs-0.3.1\n${NETWORK}`),
    { kind: 'unknown', message: `解析视频失败：${NETWORK}` },
  ],
];

function expectText(actual: string | undefined, expected: RegExp | string | undefined) {
  if (expected === undefined) return;
  if (typeof expected === 'string') expect(actual).toContain(expected);
  else expect(actual).toMatch(expected);
}

function expectNoText(actual: string | undefined, unexpected: RegExp | string | undefined) {
  if (unexpected === undefined) return;
  if (typeof unexpected === 'string') expect(actual ?? '').not.toContain(unexpected);
  else expect(actual ?? '').not.toMatch(unexpected);
}

describe('yt-dlp failure rules for inspect', () => {
  const harnesses: YtDlpModuleHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function inspectFailure(cookieSource: CookieSource, handler: FakeYtDlpHandler): Promise<YtDlpFailure> {
    const h = await createYtDlpModuleHarness({ inspect: handler });
    harnesses.push(h);
    await h.syncCookies();
    await h.useCookieSource(cookieSource);
    const error: unknown = await h.ytDlp.inspect(VIDEO).then(
      () => new Error('inspect unexpectedly succeeded'),
      (err: unknown) => err,
    );
    if (!(error instanceof YtDlpError)) throw new Error(`expected a YtDlpError, got ${String(error)}`);
    return error.failure;
  }

  it.each(ROWS)('classifies %s', async (_name, cookieSource, handler, expected) => {
    const failure = await inspectFailure(cookieSource, handler);

    expect(failure.kind).toBe(expected.kind);
    expectText(failure.message, expected.message);
    expectText(failure.hint, expected.hint);
    expectNoText(failure.hint, expected.notHint);
    expectNoText(failure.message, expected.notMessage);
  });

  it('keeps the raw yt-dlp output as the detail', async () => {
    const failure = await inspectFailure(NONE, failsWith(`${JS_WARNING}\n${BOT_CHECK}`));

    expect(failure.detail).toContain(JS_WARNING);
    expect(failure.detail).toContain(BOT_CHECK);
  });

  it('fails with install guidance and never inspects when Synced Cookies were never synced', async () => {
    const h = await createYtDlpModuleHarness({ inspect: failsWith(BOT_CHECK) });
    harnesses.push(h);
    await h.useCookieSource(EXTENSION);

    const error: unknown = await h.ytDlp.inspect(VIDEO).catch((err: unknown) => err);

    if (!(error instanceof YtDlpError)) throw new Error(`expected a YtDlpError, got ${String(error)}`);
    const { failure } = error;
    expect(failure.kind).toBe('synced_cookies_missing');
    expect(failure.message).toContain('配套扩展');
    expect(failure.hint).toContain('立即同步');
    expect(h.fake.calls.filter((call) => call.action === 'inspect')).toHaveLength(0);
  });

  it('reports a missing yt-dlp before never-synced Synced Cookies', async () => {
    const h = await createYtDlpModuleHarness({ inspect: missingExecutable, version: missingExecutable });
    harnesses.push(h);
    await h.useCookieSource(EXTENSION);

    const error: unknown = await h.ytDlp.inspect(VIDEO).catch((err: unknown) => err);

    if (!(error instanceof YtDlpError)) throw new Error(`expected a YtDlpError, got ${String(error)}`);
    expect(error.failure.kind).toBe('yt_dlp_missing');
  });

  it('rejects with an AbortError, not a yt-dlp failure, when the signal is aborted', async () => {
    const h = await createYtDlpModuleHarness({
      inspect: async (_call, ctx) => {
        await ctx.waitForAbort();
        return { stderr: 'ERROR: Interrupted by user\n', exitCode: 1 };
      },
    });
    harnesses.push(h);
    const controller = new AbortController();

    const pending = h.ytDlp.inspect(VIDEO, { signal: controller.signal }).catch((err: unknown) => err);
    await expect.poll(() => h.fake.calls.length).toBe(1);
    controller.abort();
    const error = await pending;

    expect(error).not.toBeInstanceOf(YtDlpError);
    expect(error).toMatchObject({ name: 'AbortError' });
  });
});

const HTTP_401 = 'ERROR: [youtube] jNQXAC9IVRw: Unable to download webpage: HTTP Error 401: Unauthorized';
const HTTP_403 = 'ERROR: [youtube] jNQXAC9IVRw: Unable to download webpage: HTTP Error 403: Forbidden';
const AGE_GATE =
  'ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm your age. This video may be inappropriate for some users.';
const FIREFOX_UNDECRYPTABLE = 'ERROR: Failed to decrypt with DPAPI. See  https://github.com/yt-dlp/yt-dlp/issues/10927';
const FIREFOX_NOT_FOUND = 'ERROR: could not find firefox cookies database in /home/user/.mozilla/firefox';

const COOKIE_TEST_ROWS: Row[] = [
  [
    'a missing yt-dlp',
    FIREFOX,
    missingExecutable,
    { kind: 'yt_dlp_missing', message: '无法完成 Cookies 有效性检测', hint: '自定义 yt-dlp 路径' },
  ],
  [
    'an HTTP 401 with Synced Cookies',
    EXTENSION,
    failsWith(HTTP_401),
    { kind: 'login_required', message: '无法完成 Cookies 有效性检测', hint: '立即同步' },
  ],
  [
    'an HTTP 403 without cookies',
    NONE,
    failsWith(HTTP_403),
    { kind: 'login_required', message: '登录或人机验证', hint: '设为「扩展同步」' },
  ],
  [
    'an age check with Firefox cookies',
    FIREFOX,
    failsWith(AGE_GATE),
    { kind: 'login_required', message: '登录或人机验证', hint: /Firefox.*扩展同步/ },
  ],
  [
    'a bot check with expired Synced Cookies',
    EXTENSION,
    failsWith(BOT_CHECK),
    { kind: 'login_required', message: '登录或人机验证', hint: /重新登录 YouTube.*「立即同步」/ },
  ],
  [
    'a locked Firefox cookie database',
    FIREFOX,
    failsWith(FIREFOX_LOCKED),
    { kind: 'browser_locked_or_encrypted', message: /无法读取 .*Firefox 的 Cookies/, hint: '扩展同步' },
  ],
  [
    'Firefox cookies that cannot be decrypted',
    FIREFOX,
    failsWith(FIREFOX_UNDECRYPTABLE),
    { kind: 'browser_locked_or_encrypted', message: /Firefox.*加密/, hint: '扩展同步' },
  ],
  [
    'a Firefox profile with no cookies database',
    FIREFOX,
    failsWith(FIREFOX_NOT_FOUND),
    { kind: 'browser_not_found', message: /未找到 .*Firefox 的本地 Cookies/, hint: '扩展同步' },
  ],
  [
    'an unsolved n challenge',
    NONE,
    failsWith(N_CHALLENGE),
    { kind: 'js_challenge_unsolved', message: '无法完成 Cookies 有效性检测', hint: UPGRADE_COMMAND },
  ],
  ['a network failure', NONE, failsWith(NETWORK), { kind: 'unknown', message: `Cookies 有效性检测失败：${NETWORK}` }],
];

describe('yt-dlp failure rules for the cookie test', () => {
  const harnesses: YtDlpModuleHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it.each(COOKIE_TEST_ROWS)('classifies %s', async (_name, cookieSource, handler, expected) => {
    const h = await createYtDlpModuleHarness({ cookieTest: handler });
    harnesses.push(h);
    await h.syncCookies();

    const result = await h.ytDlp.testCookies({ cookieSource });

    if (result.ok) throw new Error('cookie test unexpectedly succeeded');
    const { failure } = result;
    expect(failure.kind).toBe(expected.kind);
    expectText(failure.message, expected.message);
    expectText(failure.hint, expected.hint);
    expectNoText(failure.hint, expected.notHint);
    expectNoText(failure.message, expected.notMessage);
  });

  it('keeps 401/403 and age checks out of inspect, where they are not about cookies', async () => {
    const h = await createYtDlpModuleHarness({ inspect: failsWith(HTTP_403) });
    harnesses.push(h);

    const error: unknown = await h.ytDlp.inspect(VIDEO).catch((err: unknown) => err);

    if (!(error instanceof YtDlpError)) throw new Error(`expected a YtDlpError, got ${String(error)}`);
    expect(error.failure.kind).toBe('unknown');
  });
});

const FFMPEG_MISSING =
  'ERROR: You have requested merging of multiple formats but ffmpeg is not installed. Aborting due to --abort-on-error';
const FFMPEG_WARNING = 'WARNING: ffmpeg not found. The downloaded format may not be the best available.';

const DOWNLOAD_ROWS: Row[] = [
  [
    'a missing yt-dlp',
    NONE,
    missingExecutable,
    { kind: 'yt_dlp_missing', message: '未检测到 yt-dlp，无法下载', hint: '自定义 yt-dlp 路径' },
  ],
  [
    'a missing ffmpeg',
    NONE,
    failsWith(FFMPEG_MISSING),
    { kind: 'ffmpeg_missing', message: '未检测到 ffmpeg', hint: '自定义 ffmpeg 路径' },
  ],
  [
    'a network failure after an ffmpeg-not-found warning',
    NONE,
    failsWith(`${FFMPEG_WARNING}\n${NETWORK}`),
    { kind: 'unknown', message: `下载失败：${NETWORK}` },
  ],
  [
    'a bot check with expired Synced Cookies',
    EXTENSION,
    failsWith(BOT_CHECK),
    { kind: 'login_required', message: /登录或人机验证.*无法下载/, hint: /重新登录 YouTube.*「立即同步」/ },
  ],
  ['a private video', NONE, failsWith(PRIVATE_VIDEO), { kind: 'video_unavailable', message: '无法访问该视频' }],
  [
    'an unsolved n challenge',
    NONE,
    failsWith(N_CHALLENGE),
    { kind: 'js_challenge_unsolved', message: /JS 挑战.*无法下载/, hint: UPGRADE_COMMAND },
  ],
  ['a network failure', NONE, failsWith(NETWORK), { kind: 'unknown', message: `下载失败：${NETWORK}` }],
];

describe('yt-dlp failure rules for download', () => {
  const harnesses: YtDlpModuleHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it.each(DOWNLOAD_ROWS)('classifies %s', async (_name, cookieSource, handler, expected) => {
    const h = await createYtDlpModuleHarness({ download: handler });
    harnesses.push(h);
    await h.syncCookies();
    await h.useCookieSource(cookieSource);

    const error: unknown = await h.ytDlp
      .download(
        {
          url: URL,
          qualityHeight: 720,
          subtitleTrack: null,
          outputDir: h.settingsStore.dataDir,
          baseFileName: 'Clip',
          inspectionSnapshotVideoId: null,
        },
        { signal: new AbortController().signal, onProgress: () => {} },
      )
      .then(
        () => new Error('download unexpectedly succeeded'),
        (err: unknown) => err,
      );
    if (!(error instanceof YtDlpError)) throw new Error(`expected a YtDlpError, got ${String(error)}`);
    const { failure } = error;

    expect(failure.kind).toBe(expected.kind);
    expectText(failure.message, expected.message);
    expectText(failure.hint, expected.hint);
    expectNoText(failure.hint, expected.notHint);
    expectNoText(failure.message, expected.notMessage);
  });
});
