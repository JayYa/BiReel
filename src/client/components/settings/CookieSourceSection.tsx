import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, FolderOpen, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookieSource,
  type CookiesTestResponse,
  type SyncedCookiesStatus,
  type YtDlpFailureKind,
} from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ButtonIcon } from '../ButtonIcon.js';

const COOKIE_MODE_OPTIONS: readonly { value: CookieSource['mode']; label: string }[] = [
  { value: 'none', label: '不使用' },
  { value: 'extension', label: '扩展同步（推荐）' },
  { value: 'browser', label: '从 Firefox 读取' },
];

export function CookieSourceSection() {
  const draft = useAppStore().settingsDraft;
  const { settings, settingsDraft } = useAppStoreSnapshot();
  const { cookieMode, cookieBrowser, cookieTestResult, extensionFolderError, showCookieMigrationNotice } =
    settingsDraft;

  return (
    <div className="check-content">
      {showCookieMigrationNotice && (
        <div role="note" aria-label="YouTube 登录来源（Cookie）已迁移">
          <Info />
          <span>
            已停用 cookies.txt 和 Chromium 直接读取，YouTube 登录来源（Cookie）已重置为「不使用」。可改用「扩展同步」。
          </span>
        </div>
      )}

      <RadioGroup
        aria-label="YouTube 登录来源（Cookie）模式"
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
          </Field>
        ))}
      </RadioGroup>
      <div className="row">
        <Button onClick={draft.testCookies} pendingAnnouncement="检测中">
          <ButtonIcon icon={ShieldCheck} />
          检测 Cookies
        </Button>
        {cookieMode !== 'none' && <p className="muted">所有解析和下载都会使用此 YouTube 登录来源（Cookie）。</p>}
      </div>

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
          <FieldDescription>Edge 和 Chrome 请用「扩展同步」。</FieldDescription>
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
            </p>
          )}
          <p>扩展自动将 YouTube 登录 Cookies 同步到本机，供 yt-dlp 使用。</p>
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
        <Button onClick={onOpenFolder}>
          <ButtonIcon icon={FolderOpen} />
          打开扩展文件夹
        </Button>
      </div>
      <Collapsible>
        <CollapsibleTrigger>
          安装步骤
          <ChevronDown aria-hidden="true" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ol aria-label="安装配套扩展">
            <li>
              在 Edge、Chrome 或 Brave 中打开扩展管理页（地址栏输入 edge://extensions、chrome://extensions 或
              brave://extensions）。
            </li>
            <li>打开页面上的「开发者模式」开关。</li>
            <li>点击「加载已解压的扩展程序」，选择上方按钮打开的 BiReel 扩展文件夹。</li>
            <li>保持浏览器登录 YouTube，扩展会自动把登录态同步到 BiReel。</li>
          </ol>
        </CollapsiblePanel>
      </Collapsible>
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
