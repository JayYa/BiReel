import { isRecord } from '../../shared/guards.js';
import { SUPPORTED_BROWSER_OPTIONS, type CookieSource, type SupportedBrowser } from '../../shared/types.js';
import { CodedError } from '../codedError.js';

export const RETIRED_UPLOADED_COOKIES_FILE = 'cookies.txt';

class CookieSourceInputError extends CodedError<'INVALID_COOKIE_SOURCE'> {
  constructor(message: string) {
    super('INVALID_COOKIE_SOURCE', message);
  }
}

function isSupportedBrowser(value: unknown): value is SupportedBrowser {
  return SUPPORTED_BROWSER_OPTIONS.some((item) => item.value === value);
}

export function sanitizeCookieSource(input: unknown): CookieSource {
  if (!isRecord(input)) {
    return { mode: 'none' };
  }
  if (input.mode === 'extension') {
    return { mode: 'extension' };
  }
  if (input.mode === 'browser' && isSupportedBrowser(input.browser)) {
    return { mode: 'browser', browser: input.browser };
  }
  return { mode: 'none' };
}

export function isRetiredCookieSource(input: unknown): boolean {
  if (!isRecord(input)) {
    return false;
  }
  return input.mode === 'file' || (input.mode === 'browser' && !isSupportedBrowser(input.browser));
}

export function validateCookieSourceInput(input: unknown): CookieSource {
  if (!isRecord(input)) {
    throw new CookieSourceInputError('YouTube 登录来源（Cookie）配置格式无效');
  }
  if (input.mode === 'none') {
    return { mode: 'none' };
  }
  if (input.mode === 'extension') {
    return { mode: 'extension' };
  }
  if (input.mode === 'browser') {
    if (!isSupportedBrowser(input.browser)) {
      throw new CookieSourceInputError('仅支持从 Firefox 读取 Cookies；Chromium 内核浏览器请改用扩展同步');
    }
    return { mode: 'browser', browser: input.browser };
  }
  throw new CookieSourceInputError('无效的 YouTube 登录来源（Cookie）模式，仅支持不使用、扩展同步或从 Firefox 读取');
}
