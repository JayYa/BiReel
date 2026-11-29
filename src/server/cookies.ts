import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieErrorKind,
  type CookieSource,
  type SupportedBrowser,
} from '../shared/types.js';
import type { HostAdapter } from './hostAdapter.js';
import {
  isJsChallengeFailure,
  JS_CHALLENGE_FAILURE_MESSAGE,
  JS_CHALLENGE_UPGRADE_HINT,
} from './jsChallenge.js';
import { SyncedCookiesMissingError, type SyncedCookiesStore } from './syncedCookies.js';

const BROWSER_LABELS = new Map<SupportedBrowser, string>(
  SUPPORTED_BROWSER_OPTIONS.map((item) => [item.value, item.label]),
);

export function getBrowserDisplayLabel(browser: SupportedBrowser): string {
  return BROWSER_LABELS.get(browser) ?? browser;
}

export async function resolveYtDlpCookieArgs(
  cookieSource: CookieSource,
  syncedCookies: SyncedCookiesStore,
): Promise<string[]> {
  if (cookieSource.mode === 'browser') {
    return ['--cookies-from-browser', cookieSource.browser];
  }
  if (cookieSource.mode === 'extension') {
    if (!(await syncedCookies.isSynced())) {
      throw new SyncedCookiesMissingError();
    }
    return ['--cookies', syncedCookies.filePath];
  }
  return [];
}

export function formatCookieTestSuccessMessage(cookieSource: CookieSource): string {
  if (cookieSource.mode === 'browser') {
    return `已成功从 ${getBrowserDisplayLabel(cookieSource.browser)} 读取 Cookies 并通过 YouTube 访问验证。`;
  }
  if (cookieSource.mode === 'extension') {
    return '已使用配套扩展同步的 Cookies 通过 YouTube 访问验证。';
  }
  return '当前未使用 Cookies，已验证可直接访问 YouTube。';
}

export interface CookieDiagnostic {
  errorKind: CookieErrorKind;
  message: string;
  hint?: string;
  detail: string;
}

const BROWSER_LOCK_OR_ENCRYPTION_PATTERNS: readonly RegExp[] = [
  /could not copy .*cookie database/i,
  /failed to decrypt with dpapi/i,
  /app-bound encryption/i,
  /app_bound_encrypted_key/i,
  /cannot decrypt/i,
  /decryption failed/i,
  /database is locked/i,
  /unable to open database file/i,
  /permissionerror/i,
  /permission denied/i,
  /errno 13/i,
  /being used by another process/i,
  /access is denied/i,
  /winerror 32/i,
  /winerror 5/i,
  /v20.*cookie/i,
];

const BROWSER_NOT_FOUND_PATTERNS: readonly RegExp[] = [
  /could not find .*cookies/i,
  /unsupported browser/i,
  /no such file or directory/i,
  /browser.*not found/i,
  /profile.*not found/i,
];

const BOT_OR_AUTH_PATTERNS: readonly RegExp[] = [
  /sign in to confirm you['’]?re not a bot/i,
  /cookies are no longer valid/i,
  /login required/i,
  /http error 401/i,
  /http error 403/i,
  /confirm your age/i,
  /sign in to confirm your age/i,
];

const YT_DLP_MISSING_PATTERNS: readonly RegExp[] = [
  /\benoent\b/i,
  /未找到可执行文件/,
  /is not recognized as an internal or external command/i,
];

export function diagnoseCookieTestError(
  rawError: string,
  cookieSource: CookieSource,
): CookieDiagnostic {
  const detail = rawError.trim().slice(0, 800);

  if (YT_DLP_MISSING_PATTERNS.some((re) => re.test(detail))) {
    return {
      errorKind: 'yt_dlp_missing',
      message: '未检测到 yt-dlp，无法执行 Cookies 有效性检测。',
      hint: '请先在上方「环境体检」中确认 yt-dlp 已安装，或填写正确的自定义 yt-dlp 路径。',
      detail,
    };
  }

  if (
    cookieSource.mode === 'browser' &&
    BROWSER_LOCK_OR_ENCRYPTION_PATTERNS.some((re) => re.test(detail))
  ) {
    return {
      errorKind: 'browser_locked_or_encrypted',
      message: `无法读取 ${getBrowserDisplayLabel(cookieSource.browser)} 的 Cookies（浏览器文件占用或加密限制）。`,
      hint: '浏览器运行时可能锁定 Cookie 数据库，导致 yt-dlp 无法直接读取。建议完全关闭该浏览器后重试，或切换到「扩展同步」模式。',
      detail,
    };
  }

  if (
    cookieSource.mode === 'browser' &&
    BROWSER_NOT_FOUND_PATTERNS.some((re) => re.test(detail))
  ) {
    return {
      errorKind: 'browser_not_found',
      message: `未找到 ${getBrowserDisplayLabel(cookieSource.browser)} 的本地 Cookies 数据。`,
      hint: '请确认本机已安装该浏览器并登录过 YouTube，或切换到「扩展同步」模式。',
      detail,
    };
  }

  if (BOT_OR_AUTH_PATTERNS.some((re) => re.test(detail))) {
    if (cookieSource.mode === 'none') {
      return {
        errorKind: 'cookies_invalid_or_expired',
        message: 'YouTube 触发了登录或人机验证，当前匿名访问受限。',
        hint: '建议切换到「扩展同步」模式，由配套扩展同步已登录 YouTube 的 Cookies。',
        detail,
      };
    }
    if (cookieSource.mode === 'extension') {
      return {
        errorKind: 'cookies_invalid_or_expired',
        message: '配套扩展同步的 Cookies 已失效或未登录 YouTube，仍触发人机验证。',
        hint: '请在装有配套扩展的浏览器中登录 YouTube，并在扩展弹窗中点击「立即同步」后重试。',
        detail,
      };
    }
    return {
      errorKind: 'cookies_invalid_or_expired',
      message: '读取到的浏览器 Cookies 已失效或未登录 YouTube，仍触发人机验证。',
      hint: '请确认该浏览器已登录 YouTube，或切换到「扩展同步」模式。',
      detail,
    };
  }

  if (isJsChallengeFailure(detail)) {
    return {
      errorKind: 'js_challenge_unsolved',
      message: `${JS_CHALLENGE_FAILURE_MESSAGE}，无法完成 Cookies 有效性检测。`,
      hint: JS_CHALLENGE_UPGRADE_HINT,
      detail,
    };
  }

  return {
    errorKind: 'network_or_unknown',
    message: 'Cookies 有效性检测失败，请检查网络连接或下方错误详情。',
    hint:
      cookieSource.mode === 'browser'
        ? '若浏览器读取持续失败，建议切换到「扩展同步」模式。'
        : undefined,
    detail,
  };
}

export function wrapHostAdapterWithCookieSource(
  baseAdapter: HostAdapter,
  resolveCookieArgs: () => Promise<string[]>,
): HostAdapter {
  return {
    checkYtDlp: (customPath) => baseAdapter.checkYtDlp(customPath),
    checkFfmpeg: (customPath) => baseAdapter.checkFfmpeg(customPath),
    pickFolder: (initialDir) => baseAdapter.pickFolder(initialDir),
    checkFolderPicker: () => baseAdapter.checkFolderPicker(),
    openFolder: (folderPath) => baseAdapter.openFolder(folderPath),
    openBrowser: (url) => baseAdapter.openBrowser(url),
    testCookies: (options) => baseAdapter.testCookies(options),
    async inspectVideo(options) {
      const cookieArgs = options.cookieArgs ?? (await resolveCookieArgs());
      return baseAdapter.inspectVideo({
        ...options,
        cookieArgs,
      });
    },
    async downloadWithYtDlp(options) {
      const cookieArgs = options.cookieArgs ?? (await resolveCookieArgs());
      return baseAdapter.downloadWithYtDlp({
        ...options,
        cookieArgs,
      });
    },
  };
}
