import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieSource,
  type SupportedBrowser,
} from '../shared/types.js';
import type { HostAdapter } from './hostAdapter.js';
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
    async downloadWithYtDlp(options) {
      const cookieArgs = options.cookieArgs ?? (await resolveCookieArgs());
      return baseAdapter.downloadWithYtDlp({
        ...options,
        cookieArgs,
      });
    },
  };
}
