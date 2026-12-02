import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Cookie, Info, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookiesTestResponse,
  type CookieSource,
  type PublicSettings,
  type SupportedBrowser,
} from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';
import { CookieTestFeedback } from './CookieTestFeedback.js';
import { SyncedCookiesPanel } from './SyncedCookiesPanel.js';
import { buildSelectedCookieSource, getBrowserLabel } from './cookieSource.js';

export interface CookieSourceSectionProps {
  api: BiReelApiClient;
  settings: PublicSettings | null;
  ytDlpPath: string;
  cookieMode: CookieSource['mode'];
  cookieBrowser: SupportedBrowser;
  onSelectCookieMode: (mode: CookieSource['mode']) => void;
  onSelectCookieBrowser: (browser: SupportedBrowser) => void;
}

const COOKIE_MODE_OPTIONS: readonly { value: CookieSource['mode']; label: string; description: string }[] = [
  { value: 'none', label: '不使用', description: '默认匿名访问，不向 yt-dlp 传递额外 Cookies 参数' },
  { value: 'extension', label: '扩展同步（推荐）', description: '由配套扩展自动同步浏览器中的 YouTube 登录态' },
  { value: 'browser', label: '从 Firefox 读取', description: '由 yt-dlp 直接读取本机 Firefox 中的 YouTube 登录态' },
];

export function CookieSourceSection({
  api,
  settings,
  ytDlpPath,
  cookieMode,
  cookieBrowser,
  onSelectCookieMode,
  onSelectCookieBrowser,
}: CookieSourceSectionProps) {
  const [cookieTestResult, setCookieTestResult] = useState<CookiesTestResponse | null>(null);
  const [showMigrationNotice, setShowMigrationNotice] = useState(false);
  const [migrationNoticeShown, setMigrationNoticeShown] = useState(false);

  if (settings?.cookieMigrationNotice && !migrationNoticeShown) {
    setMigrationNoticeShown(true);
    setShowMigrationNotice(true);
  }

  useEffect(() => {
    if (migrationNoticeShown) {
      void api.markCookieMigrationNoticeSeen().catch(() => undefined);
    }
  }, [api, migrationNoticeShown]);

  const selectCookieMode = (mode: CookieSource['mode']) => {
    onSelectCookieMode(mode);
    setCookieTestResult(null);
    setShowMigrationNotice(false);
  };

  const handleTestCookies = async () => {
    setCookieTestResult(null);
    try {
      const result = await api.testCookies({
        cookieSource: buildSelectedCookieSource(cookieMode, cookieBrowser),
        ...(ytDlpPath.trim() ? { ytDlpPath: ytDlpPath.trim() } : {}),
      });
      setCookieTestResult(result);
    } catch (err) {
      setCookieTestResult({
        ok: false,
        mode: cookieMode,
        failure: {
          kind: 'unknown',
          message: err instanceof Error ? err.message : 'Cookies 有效性检测失败',
        },
        latencyMs: 0,
      });
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <Cookie />
            YouTube Cookie Source
          </h2>
          <p className="card-subtitle">
            用于应对 YouTube 登录校验或人机风控；配置后将自动应用于所有解析与下载任务，无需手填本地路径
          </p>
        </div>
        <div>
          <span>
            {settings?.cookieSource.mode === 'browser'
              ? `浏览器：${getBrowserLabel(settings.cookieSource.browser)}`
              : settings?.cookieSource.mode === 'extension'
                ? '扩展同步'
                : '未使用'}
          </span>
          <Button onClick={handleTestCookies} pendingAnnouncement="检测中">
            <ShieldCheck />
            检测 Cookies
          </Button>
        </div>
      </div>

      {showMigrationNotice && (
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
          if (mode) selectCookieMode(mode);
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

      {cookieMode === 'extension' && <SyncedCookiesPanel api={api} syncedCookies={settings?.syncedCookies ?? null} />}

      {cookieMode === 'browser' && (
        <Field>
          <FieldLabel>选择浏览器</FieldLabel>
          <Select
            items={[...SUPPORTED_BROWSER_OPTIONS]}
            value={cookieBrowser}
            onValueChange={(browser) => {
              if (!browser) return;
              onSelectCookieBrowser(browser);
              setCookieTestResult(null);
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
          onSwitchToExtensionMode={() => selectCookieMode('extension')}
        />
      )}
    </section>
  );
}
