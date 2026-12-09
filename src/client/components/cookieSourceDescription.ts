import { getBrowserLabel, type CookieSource } from '../../shared/types.js';

export function describeCookieSource(source: CookieSource | undefined): string {
  if (source?.mode === 'browser') {
    return `浏览器：${getBrowserLabel(source.browser)}`;
  }
  return source?.mode === 'extension' ? '扩展同步' : '未使用';
}
