import { RefreshCw } from 'lucide-react';
import type { SyncedCookiesStatus } from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';
import { CompanionExtensionInstallGuide } from './CompanionExtensionInstallGuide.js';
import { formatSyncedAt } from './cookieSource.js';
import './SyncedCookiesPanel.css';

export interface SyncedCookiesPanelProps {
  api: BiReelApiClient;
  syncedCookies: SyncedCookiesStatus | null;
}

export function SyncedCookiesPanel({ api, syncedCookies }: SyncedCookiesPanelProps) {
  return (
    <div className="cookie-panel">
      <div className="synced-cookies-status">
        <RefreshCw size={18} className="synced-cookies-icon" />
        <div>
          {syncedCookies && syncedCookies.cookieCount === 0 ? (
            <div className="synced-cookies-status-row">
              <span className="pill pill-neutral">未登录</span>
              <span>
                最近同步：{formatSyncedAt(syncedCookies.syncedAt)}，但浏览器中未登录
                YouTube，请登录后在扩展弹窗中点击「立即同步」
              </span>
            </div>
          ) : syncedCookies ? (
            <div className="synced-cookies-status-row">
              <span className="pill pill-success">已同步</span>
              <span>
                最近同步：{formatSyncedAt(syncedCookies.syncedAt)}，共 {syncedCookies.cookieCount} 个 Cookies
              </span>
            </div>
          ) : (
            <div className="synced-cookies-status-row">
              <span className="pill pill-neutral">未同步</span>
              <span>尚未收到配套扩展同步的 Cookies</span>
            </div>
          )}
          <div className="field-hint">
            配套扩展（Companion Extension）会在浏览器中自动把 youtube.com 的登录 Cookies 同步到 BiReel，解析与下载时交给
            yt-dlp 使用。
          </div>
        </div>
      </div>
      <CompanionExtensionInstallGuide api={api} />
    </div>
  );
}
