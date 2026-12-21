import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, FolderOpen, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieSource,
  type CookiesTestResponse,
  type SyncedCookiesStatus,
  type YtDlpFailureKind,
} from '../../../shared/types.js';
import { useAppStoreSnapshot } from '../../appStore/index.js';
import { useSettingsDraft, useSettingsDraftSnapshot } from '../../settingsDraft/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

const COOKIE_MODE_OPTIONS: readonly { value: CookieSource['mode']; label: string; description: string }[] = [
  { value: 'none', label: '不使用', description: '默认匿名访问，不向 yt-dlp 传递额外 Cookies 参数' },
  { value: 'extension', label: '扩展同步（推荐）', description: '由配套扩展自动同步浏览器中的 YouTube 登录态' },
  { value: 'browser', label: '从 Firefox 读取', description: '由 yt-dlp 直接读取本机 Firefox 中的 YouTube 登录态' },
];

export function CookieSourceSection() {
  const draft = useSettingsDraft();
  const { cookieMode, cookieBrowser, cookieTestResult, extensionFolderError, showCookieMigrationNotice } =
    useSettingsDraftSnapshot();
  const { settings } = useAppStoreSnapshot();

  return (
    <div className="check-content">
      <div className="row">
        <p className="muted">遇到 YouTube 登录校验或人机验证时使用，配置后对所有解析和下载生效。</p>
        <Button onClick={draft.testCookies} pendingAnnouncement="检测中">
          <ButtonIcon icon={ShieldCheck} />
          检测 Cookies
        </Button>
      </div>

      {showCookieMigrationNotice && (
        <div role="note" aria-label="Cookie Source 已迁移">
          <Info />
          <span>
            BiReel 不再支持上传 cookies.txt，也不再读取 Edge、Chrome 等 Chromium 内核浏览器的
            Cookies，原有设置已切换为「不使用」。推荐安装配套扩展（Companion
            Extension）并选择「扩展同步」，由扩展自动同步 YouTube 登录态。
          </span>
        </div>
      )}

      <RadioGroup
        aria-label="YouTube Cookie Source 模式"
        value={cookieMode}
        onValueChange={(mode) => {
          if (mode) draft.setCookieMode(mode);
        }}
      >
        {COOKIE_MODE_OPTIONS.map((option) => (
          <Field key={option.value}>
            <Radio value={option.value}>
              <RadioIndicator />
            </Radio>
            <FieldLabel>{option.label}</FieldLabel>
            <FieldDescription>{option.description}</FieldDescription>
          </Field>
        ))}
      </RadioGroup>

      {cookieMode === 'extension' && (
        <SyncedCookiesPanel syncedCookies={settings?.syncedCookies ?? null}>
          <CompanionExtensionInstallGuide
            extensionFolderError={extensionFolderError}
            onOpenFolder={draft.openCompanionExtensionFolder}
          />
        </SyncedCookiesPanel>
      )}

      {cookieMode === 'browser' && (
        <Field>
          <FieldLabel>选择浏览器</FieldLabel>
          <Select
            items={[...SUPPORTED_BROWSER_OPTIONS]}
            value={cookieBrowser}
            onValueChange={(browser) => {
              if (browser) draft.setCookieBrowser(browser);
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_BROWSER_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            Edge、Chrome 等 Chromium 内核浏览器在 Windows 下会锁定并加密 Cookies，请改用「扩展同步」。
          </FieldDescription>
        </Field>
      )}

      {cookieTestResult && (
        <CookieTestFeedback
          cookieTestResult={cookieTestResult}
          onSwitchToExtensionMode={() => draft.setCookieMode('extension')}
        />
      )}
    </div>
  );
}

function formatSyncedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

function SyncedCookiesPanel({
  syncedCookies,
  children,
}: {
  syncedCookies: SyncedCookiesStatus | null;
  children: ReactNode;
}) {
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
      {children}
    </div>
  );
}

function CompanionExtensionInstallGuide({
  extensionFolderError,
  onOpenFolder,
}: {
  extensionFolderError: string | null;
  onOpenFolder: () => Promise<void>;
}) {
  return (
    <div className="stack-tight">
      <div className="row">
        <strong>安装配套扩展</strong>
        <Button onClick={onOpenFolder}>
          <ButtonIcon icon={FolderOpen} />
          打开扩展文件夹
        </Button>
      </div>
      <ol aria-label="安装配套扩展">
        <li>
          在 Edge、Chrome 或 Brave 中打开扩展管理页（地址栏输入 edge://extensions、chrome://extensions 或
          brave://extensions）。
        </li>
        <li>打开页面上的「开发者模式」开关。</li>
        <li>点击「加载已解压的扩展程序」，选择上方按钮打开的 BiReel 扩展文件夹。</li>
        <li>保持浏览器登录 YouTube，扩展会自动把登录态同步到 BiReel。</li>
      </ol>
      {extensionFolderError && (
        <div role="status">
          <AlertCircle />
          <span>{extensionFolderError}</span>
        </div>
      )}
    </div>
  );
}

const SWITCH_TO_EXTENSION_KINDS: ReadonlySet<YtDlpFailureKind> = new Set([
  'browser_locked_or_encrypted',
  'browser_not_found',
]);

function CookieTestFeedback({
  cookieTestResult,
  onSwitchToExtensionMode,
}: {
  cookieTestResult: CookiesTestResponse;
  onSwitchToExtensionMode: () => void;
}) {
  const failure = cookieTestResult.ok ? null : cookieTestResult.failure;
  return (
    <div role="status" className="media-row">
      {cookieTestResult.ok ? <CheckCircle2 /> : <AlertCircle />}
      <div>
        <p>
          {cookieTestResult.ok
            ? `${cookieTestResult.message}（耗时 ${cookieTestResult.latencyMs} ms）`
            : cookieTestResult.failure.message}
        </p>
        {failure?.hint && <p>{failure.hint}</p>}
        {failure && SWITCH_TO_EXTENSION_KINDS.has(failure.kind) && (
          <Button onClick={onSwitchToExtensionMode}>
            <RefreshCw />
            切换到扩展同步
          </Button>
        )}
        {failure?.detail && <pre>{failure.detail}</pre>}
      </div>
    </div>
  );
}
