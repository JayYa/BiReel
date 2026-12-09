import { RefreshCw } from 'lucide-react';
import type { SyncedCookiesStatus } from '../../../shared/types.js';
import { CompanionExtensionInstallGuide } from './CompanionExtensionInstallGuide.js';

function formatSyncedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

export interface SyncedCookiesPanelProps {
  syncedCookies: SyncedCookiesStatus | null;
}

export function SyncedCookiesPanel({ syncedCookies }: SyncedCookiesPanelProps) {
  return (
    <div className="stack-tight">
      <div className="media-row">
        <RefreshCw />
        <div>
          {syncedCookies && syncedCookies.cookieCount === 0 ? (
            <p>
              <strong>未登录</strong>
              最近同步：{formatSyncedAt(syncedCookies.syncedAt)}，但浏览器中未登录
              YouTube，请登录后在扩展弹窗中点击「立即同步」
            </p>
          ) : syncedCookies ? (
            <p>
              <strong>已同步</strong>
              最近同步：{formatSyncedAt(syncedCookies.syncedAt)}，共 {syncedCookies.cookieCount} 个 Cookies
            </p>
          ) : (
            <p>
              <strong>未同步</strong>
              尚未收到配套扩展同步的 Cookies
            </p>
          )}
          <p>
            配套扩展（Companion Extension）会在浏览器中自动把 youtube.com 的登录 Cookies 同步到 BiReel，解析与下载时交给
            yt-dlp 使用。
          </p>
        </div>
      </div>
      <CompanionExtensionInstallGuide />
    </div>
  );
}
