import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import { Info, ShieldCheck } from 'lucide-react';
import { SUPPORTED_BROWSER_OPTIONS, type CookieSource } from '../../../shared/types.js';
import { useAppStoreSnapshot } from '../../appStore/index.js';
import { useSettingsDraft, useSettingsDraftSnapshot } from '../../settingsDraft/index.js';
import { CookieTestFeedback } from './CookieTestFeedback.js';
import { SyncedCookiesPanel } from './SyncedCookiesPanel.js';
import { ButtonIcon } from '../ButtonIcon.js';

const COOKIE_MODE_OPTIONS: readonly { value: CookieSource['mode']; label: string; description: string }[] = [
  { value: 'none', label: '不使用', description: '默认匿名访问，不向 yt-dlp 传递额外 Cookies 参数' },
  { value: 'extension', label: '扩展同步（推荐）', description: '由配套扩展自动同步浏览器中的 YouTube 登录态' },
  { value: 'browser', label: '从 Firefox 读取', description: '由 yt-dlp 直接读取本机 Firefox 中的 YouTube 登录态' },
];

export function CookieSourceSection() {
  const draft = useSettingsDraft();
  const { cookieMode, cookieBrowser, cookieTestResult, showCookieMigrationNotice } = useSettingsDraftSnapshot();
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

      {cookieMode === 'extension' && <SyncedCookiesPanel syncedCookies={settings?.syncedCookies ?? null} />}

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
