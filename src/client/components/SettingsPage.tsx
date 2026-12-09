import { Button } from '@ui-sdk/react/button';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, Save } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { EnvironmentCheckResult, PublicSettings } from '../../shared/types.js';
import { useAppStoreSnapshot } from '../appStore/index.js';
import { SettingsDraftProvider, useSettingsDraft, useSettingsDraftSnapshot } from '../settingsDraft/index.js';
import { CookieSourceSection } from './settings/CookieSourceSection.js';
import { type CheckState, ChecklistItem } from './settings/ChecklistItem.js';
import { describeCookieSource } from './settings/cookieSource.js';
import { DeepSeekSection } from './settings/DeepSeekSection.js';
import { DownloadDirSection } from './settings/DownloadDirSection.js';
import { EnvironmentCheckSection } from './settings/EnvironmentCheckSection.js';

interface CheckConclusion {
  state: CheckState;
  summary: string;
}

function toolsConclusion(check: EnvironmentCheckResult | null): CheckConclusion {
  if (!check) return { state: 'pending', summary: '检测中…' };
  const tools = [
    { name: 'yt-dlp', tool: check.ytDlp },
    { name: 'ffmpeg', tool: check.ffmpeg },
  ];
  const missing = tools.filter(({ tool }) => !tool.available).map(({ name }) => name);
  if (missing.length > 0) return { state: 'failed', summary: `缺少 ${missing.join('、')}` };
  const outdated = tools.filter(({ tool }) => tool.outdated).map(({ name }) => name);
  if (outdated.length > 0) return { state: 'warn', summary: `${outdated.join('、')} 可更新` };
  return {
    state: 'ok',
    summary: tools.map(({ name, tool }) => `${name} ${tool.version ?? '版本未知'}`).join(' · '),
  };
}

function downloadDirConclusion(settings: PublicSettings | null): CheckConclusion {
  if (!settings) return { state: 'pending', summary: '加载中…' };
  return settings.defaultDownloadDir
    ? { state: 'ok', summary: settings.defaultDownloadDir }
    : { state: 'failed', summary: '未设置' };
}

function deepSeekConclusion(check: EnvironmentCheckResult | null): CheckConclusion {
  if (!check) return { state: 'pending', summary: '检测中…' };
  return check.deepseek.configured
    ? { state: 'ok', summary: `已配置 · ${check.deepseek.model}` }
    : { state: 'warn', summary: '未配置，只影响非中文字幕的翻译' };
}

function cookieConclusion(settings: PublicSettings | null): CheckConclusion {
  if (!settings) return { state: 'pending', summary: '加载中…' };
  return settings.cookieSource.mode === 'none'
    ? { state: 'optional', summary: '未使用，遇到登录校验时再配置' }
    : { state: 'ok', summary: describeCookieSource(settings.cookieSource) };
}

export function SettingsPage() {
  return (
    <SettingsDraftProvider>
      <SettingsForm />
    </SettingsDraftProvider>
  );
}

function SettingsForm() {
  const { settings, environmentCheck } = useAppStoreSnapshot();
  const draft = useSettingsDraft();
  const { apiKeyInput, clearSavedApiKey, baseUrl, model, ytDlpPath, cookieMode, cookieBrowser, saveError } =
    useSettingsDraftSnapshot();
  const tools = toolsConclusion(environmentCheck);
  const downloadDir = downloadDirConclusion(settings);
  const deepSeek = deepSeekConclusion(environmentCheck);
  const cookie = cookieConclusion(settings);

  const handleSave = async (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (!event.currentTarget.closest('form')?.reportValidity()) return;
    const outcome = await draft.save();
    if (!outcome.saved) return;
    toast.success('设置已保存');
    await outcome.environmentCheck;
  };

  return (
    <form className="settings" onSubmit={(event) => event.preventDefault()}>
      <h1 className="visually-hidden">设置</h1>
      <ChecklistItem title="环境体检" {...tools}>
        <EnvironmentCheckSection />
      </ChecklistItem>

      <ChecklistItem title="下载与数据目录" {...downloadDir}>
        <DownloadDirSection />
      </ChecklistItem>

      <ChecklistItem title="DeepSeek 翻译配置" {...deepSeek}>
        <DeepSeekSection
          apiKeyInput={apiKeyInput}
          onApiKeyInputChange={draft.setApiKeyInput}
          clearSavedApiKey={clearSavedApiKey}
          onClearSavedApiKeyChange={draft.setClearSavedApiKey}
          baseUrl={baseUrl}
          onBaseUrlChange={draft.setBaseUrl}
          model={model}
          onModelChange={draft.setModel}
        />
      </ChecklistItem>

      <ChecklistItem title="YouTube Cookie Source" {...cookie}>
        <CookieSourceSection
          ytDlpPath={ytDlpPath}
          cookieMode={cookieMode}
          cookieBrowser={cookieBrowser}
          onSelectCookieMode={draft.setCookieMode}
          onSelectCookieBrowser={draft.setCookieBrowser}
        />
      </ChecklistItem>

      {saveError && (
        <p role="alert" className="banner" data-tone="failed">
          <AlertCircle />
          {saveError}
        </p>
      )}
      <div className="settings-submit">
        <Button type="submit" data-variant="solid" onClick={handleSave}>
          <Save />
          保存设置
        </Button>
      </div>
    </form>
  );
}
