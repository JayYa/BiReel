import path from 'node:path';
import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieErrorKind,
  type CookieSource,
  type SupportedBrowser,
} from '../shared/types.js';
import type { HostAdapter } from './hostAdapter.js';
import { SyncedCookiesMissingError, type SyncedCookiesStore } from './syncedCookies.js';

const BROWSER_LABELS = new Map<SupportedBrowser, string>(
  SUPPORTED_BROWSER_OPTIONS.map((item) => [item.value, item.label]),
);

const MAX_COOKIES_BYTES = 1024 * 1024;

export function getBrowserDisplayLabel(browser: SupportedBrowser): string {
  return BROWSER_LABELS.get(browser) ?? browser;
}

export function buildYtDlpCookieArgs(
  cookieSource: CookieSource,
  cookiesFilePath: string,
): string[] {
  if (cookieSource.mode === 'browser') {
    return ['--cookies-from-browser', cookieSource.browser];
  }
  if (cookieSource.mode === 'file' || cookieSource.mode === 'extension') {
    return ['--cookies', cookiesFilePath];
  }
  return [];
}

export interface ManagedCookieFiles {
  uploadedCookiesPath: string;
  syncedCookies: SyncedCookiesStore;
}

export async function resolveYtDlpCookieArgs(
  cookieSource: CookieSource,
  files: ManagedCookieFiles,
): Promise<string[]> {
  if (cookieSource.mode === 'extension') {
    if (!(await files.syncedCookies.isSynced())) {
      throw new SyncedCookiesMissingError();
    }
    return buildYtDlpCookieArgs(cookieSource, files.syncedCookies.filePath);
  }
  return buildYtDlpCookieArgs(cookieSource, files.uploadedCookiesPath);
}

export function sanitizeCookieFileName(fileName?: string): string {
  const raw = typeof fileName === 'string' ? fileName.trim() : '';
  if (!raw) {
    return 'cookies.txt';
  }
  const normalized = raw.replace(/\\/g, '/');
  const base = path.posix.basename(normalized).replace(/[\p{Cc}<>:"|?*]/gu, '').trim();
  if (!base || base === '.' || base === '..') {
    return 'cookies.txt';
  }
  return base.slice(0, 120);
}

export function validateCookiesTxtContent(
  content: string,
): { valid: true } | { valid: false; error: string } {
  if (typeof content !== 'string') {
    return { valid: false, error: '请上传文本格式的 cookies.txt 文件。' };
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_COOKIES_BYTES) {
    return { valid: false, error: 'cookies.txt 文件过大（超过 1 MB），请确认选择了正确的导出文件。' };
  }
  if (content.includes('\u0000')) {
    return { valid: false, error: '检测到二进制文件内容，请上传纯文本 Netscape 格式的 cookies.txt 文件。' };
  }

  const trimmed = content.trim();
  if (!trimmed) {
    return { valid: false, error: 'cookies.txt 内容为空，请重新导出后再上传。' };
  }

  const lines = content.split(/\r?\n/);
  let cookieEntryCount = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') && !line.startsWith('#HttpOnly_')) {
      continue;
    }
    const fields = rawLine.replace(/\r$/, '').split('\t');
    if (fields.length >= 6 && fields[0]!.trim().length > 0 && fields[5]!.trim().length > 0) {
      cookieEntryCount += 1;
    }
  }

  if (cookieEntryCount === 0) {
    return {
      valid: false,
      error:
        'cookies.txt 格式无效：未检测到有效的 Netscape Cookie 记录，请使用浏览器扩展导出标准 cookies.txt 文件。',
    };
  }

  return { valid: true };
}

export function formatCookieTestSuccessMessage(cookieSource: CookieSource): string {
  if (cookieSource.mode === 'browser') {
    return `已成功从 ${getBrowserDisplayLabel(cookieSource.browser)} 读取 Cookies 并通过 YouTube 访问验证。`;
  }
  if (cookieSource.mode === 'file') {
    return `已使用托管的 ${cookieSource.fileName} 通过 YouTube 访问验证。`;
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
      message: `无法读取 ${getBrowserDisplayLabel(cookieSource.browser)} 的 Cookies（Windows 浏览器文件占用或加密限制）。`,
      hint: 'Windows 下新版 Edge / Chrome 启用了 App-Bound Encryption 或运行时会锁定 Cookie 数据库，导致 yt-dlp 无法直接读取。建议完全关闭该浏览器后重试，或直接切换到「上传 cookies.txt」模式（用浏览器扩展导出 cookies.txt 后拖拽上传）。',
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
      hint: '请确认本机已安装该浏览器并登录过 YouTube，或直接切换到「上传 cookies.txt」模式。',
      detail,
    };
  }

  if (BOT_OR_AUTH_PATTERNS.some((re) => re.test(detail))) {
    if (cookieSource.mode === 'none') {
      return {
        errorKind: 'cookies_invalid_or_expired',
        message: 'YouTube 触发了登录或人机验证，当前匿名访问受限。',
        hint: '建议选择「从本机浏览器读取」或「上传 cookies.txt」模式配置已登录 YouTube 的 Cookies。',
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
    if (cookieSource.mode === 'browser') {
      return {
        errorKind: 'cookies_invalid_or_expired',
        message: '读取到的浏览器 Cookies 已失效或未登录 YouTube，仍触发人机验证。',
        hint: '请确认该浏览器已登录 YouTube，或导出最新 cookies.txt 并切换至「上传 cookies.txt」模式。',
        detail,
      };
    }
    return {
      errorKind: 'cookies_invalid_or_expired',
      message: '已上传的 cookies.txt 无效或已过期，仍触发 YouTube 登录/人机验证。',
      hint: '请在已登录 YouTube 的浏览器中重新导出最新 cookies.txt，并拖拽上传覆盖旧文件。',
      detail,
    };
  }

  return {
    errorKind: 'network_or_unknown',
    message: 'Cookies 有效性检测失败，请检查网络连接或下方错误详情。',
    hint:
      cookieSource.mode === 'browser'
        ? '若浏览器读取持续失败，建议直接切换到「上传 cookies.txt」模式。'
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
