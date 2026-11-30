import type { CookieSource } from '../../shared/types.js';
import { getBrowserDisplayLabel } from '../cookies.js';

export interface CookieSourceProfile {
  args(syncedCookiesFile: string): string[];
  loginHint: string;
  cookieTestSuccessMessage: string;
  browserLabel: string | undefined;
}

export function cookieSourceProfile(cookieSource: CookieSource): CookieSourceProfile {
  switch (cookieSource.mode) {
    case 'browser': {
      const browserLabel = getBrowserDisplayLabel(cookieSource.browser);
      return {
        args: () => ['--cookies-from-browser', cookieSource.browser],
        loginHint: `请确认 ${browserLabel} 已登录 YouTube，或在「设置」页改用「扩展同步」。`,
        cookieTestSuccessMessage: `已成功从 ${browserLabel} 读取 Cookies 并通过 YouTube 访问验证。`,
        browserLabel,
      };
    }
    case 'extension':
      return {
        args: (syncedCookiesFile) => ['--cookies', syncedCookiesFile],
        loginHint: '请在浏览器中重新登录 YouTube，再在配套扩展弹窗中点击「立即同步」后重试。',
        cookieTestSuccessMessage: '已使用配套扩展同步的 Cookies 通过 YouTube 访问验证。',
        browserLabel: undefined,
      };
    case 'none':
      return {
        args: () => [],
        loginHint: '请前往「设置」页将 Cookie Source 设为「扩展同步」并完成同步后重试。',
        cookieTestSuccessMessage: '当前未使用 Cookies，已验证可直接访问 YouTube。',
        browserLabel: undefined,
      };
  }
}
