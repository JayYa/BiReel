import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieSource,
  type PublicSettings,
  type SupportedBrowser,
} from '../../../shared/types.js';

export async function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('读取本地文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

export function getBrowserLabel(browser: SupportedBrowser): string {
  return SUPPORTED_BROWSER_OPTIONS.find((item) => item.value === browser)?.label ?? browser;
}

export function formatUploadedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function buildSelectedCookieSource(
  cookieMode: CookieSource['mode'],
  cookieBrowser: SupportedBrowser,
  settings: PublicSettings | null,
): CookieSource {
  if (cookieMode === 'browser') {
    return { mode: 'browser', browser: cookieBrowser };
  }
  if (cookieMode === 'extension') {
    return { mode: 'extension' };
  }
  if (cookieMode === 'file') {
    if (settings?.cookieSource.mode === 'file') {
      return settings.cookieSource;
    }
    return { mode: 'file', fileName: 'cookies.txt', uploadedAt: '' };
  }
  return { mode: 'none' };
};
