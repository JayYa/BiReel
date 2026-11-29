import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieSource,
  type SupportedBrowser,
} from '../../../shared/types.js';

export function getBrowserLabel(browser: SupportedBrowser): string {
  return SUPPORTED_BROWSER_OPTIONS.find((item) => item.value === browser)?.label ?? browser;
}

export function formatSyncedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function buildSelectedCookieSource(
  cookieMode: CookieSource['mode'],
  cookieBrowser: SupportedBrowser,
): CookieSource {
  if (cookieMode === 'browser') {
    return { mode: 'browser', browser: cookieBrowser };
  }
  if (cookieMode === 'extension') {
    return { mode: 'extension' };
  }
  return { mode: 'none' };
}
