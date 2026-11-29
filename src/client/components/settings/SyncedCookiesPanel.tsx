import { RefreshCw } from 'lucide-react';
import type { SyncedCookiesStatus } from '../../../shared/types.js';
import { formatUploadedAt } from './cookieSource.js';

export interface SyncedCookiesPanelProps {
  syncedCookies: SyncedCookiesStatus | null;
}

export function SyncedCookiesPanel({ syncedCookies }: SyncedCookiesPanelProps) {
  return (
    <div className="cookie-panel">
      <div className="cookie-file-meta">
        <RefreshCw size={18} className="cookie-file-icon" />
        <div>
          {syncedCookies ? (
            <div className="cookie-file-name-row">
              <span className="pill pill-success">已同步</span>
              <span>
                最近同步：{formatUploadedAt(syncedCookies.syncedAt)}，共 {syncedCookies.cookieCount} 个
                Cookies
              </span>
            </div>
          ) : (
            <div className="cookie-file-name-row">
              <span className="pill pill-neutral">未同步</span>
              <span>尚未收到配套扩展同步的 Cookies</span>
            </div>
          )}
          <div className="field-hint">
            配套扩展（Companion Extension）会在浏览器中自动把 youtube.com 的登录 Cookies 同步到 BiReel，解析与下载时交给 yt-dlp 使用。
          </div>
        </div>
      </div>
    </div>
  );
}
