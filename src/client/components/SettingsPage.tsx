import { Button } from '@ui-sdk/react/button';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, Save } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import {
  type CookieSource,
  type EnvironmentCheckResult,
  type PublicSettings,
  type SupportedBrowser,
} from '../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../appStore/index.js';
import { CookieSourceSection } from './settings/CookieSourceSection.js';
import { type CheckState, ChecklistItem } from './settings/ChecklistItem.js';
import { buildSelectedCookieSource, describeCookieSource } from './settings/cookieSource.js';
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
  const store = useAppStore();
  const { settings, environmentCheck } = useAppStoreSnapshot();
  const tools = toolsConclusion(environmentCheck);
  const downloadDir = downloadDirConclusion(settings);
  const deepSeek = deepSeekConclusion(environmentCheck);
  const cookie = cookieConclusion(settings);
  const [defaultDownloadDir, setDefaultDownloadDir] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearSavedApiKey, setClearSavedApiKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [ytDlpPath, setYtDlpPath] = useState('');
  const [ffmpegPath, setFfmpegPath] = useState('');

  const [cookieMode, setCookieMode] = useState<CookieSource['mode']>('none');
  const [cookieBrowser, setCookieBrowser] = useState<SupportedBrowser>('firefox');
  const [cookieModeTouched, setCookieModeTouched] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  const [saveError, setSaveError] = useState<string | null>(null);

  const applySettingsToDraft = (next: PublicSettings, options: { preserveCookieSelection: boolean }) => {
    setDefaultDownloadDir(next.defaultDownloadDir);
    setBaseUrl(next.deepseek.baseUrl);
    setModel(next.deepseek.model);
    setYtDlpPath(next.binaries.ytDlpPath);
    setFfmpegPath(next.binaries.ffmpegPath);
    if (!options.preserveCookieSelection) {
      setCookieMode(next.cookieSource.mode);
      if (next.cookieSource.mode === 'browser') {
        setCookieBrowser(next.cookieSource.browser);
      }
    }
    setApiKeyInput('');
    setClearSavedApiKey(false);
  };

  if (settings && !hydrated) {
    setHydrated(true);
    applySettingsToDraft(settings, { preserveCookieSelection: cookieModeTouched });
  }

  const handleSave = async (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (!event.currentTarget.closest('form')?.reportValidity()) return;
    setSaveError(null);

    try {
      const { settings: updated, environmentCheck } = await store.saveSettings({
        defaultDownloadDir: defaultDownloadDir.trim(),
        deepseek: { apiKey: apiKeyInput, baseUrl, model, clearApiKey: clearSavedApiKey },
        binaries: {
          ytDlpPath: ytDlpPath.trim(),
          ffmpegPath: ffmpegPath.trim(),
        },
        cookieSource: buildSelectedCookieSource(cookieMode, cookieBrowser),
      });
      setHydrated(true);
      setCookieModeTouched(false);
      applySettingsToDraft(updated, { preserveCookieSelection: false });
      toast.success('设置已保存');
      await environmentCheck;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存设置失败');
    }
  };

  return (
    <form className="settings" onSubmit={(event) => event.preventDefault()}>
      <h1 className="visually-hidden">设置</h1>
      <ChecklistItem title="环境体检" {...tools}>
        <EnvironmentCheckSection
          ytDlpPath={ytDlpPath}
          onYtDlpPathChange={setYtDlpPath}
          ffmpegPath={ffmpegPath}
          onFfmpegPathChange={setFfmpegPath}
        />
      </ChecklistItem>

      <ChecklistItem title="下载与数据目录" {...downloadDir}>
        <DownloadDirSection
          defaultDownloadDir={defaultDownloadDir}
          onDefaultDownloadDirChange={setDefaultDownloadDir}
        />
      </ChecklistItem>

      <ChecklistItem title="DeepSeek 翻译配置" {...deepSeek}>
        <DeepSeekSection
          apiKeyInput={apiKeyInput}
          onApiKeyInputChange={setApiKeyInput}
          clearSavedApiKey={clearSavedApiKey}
          onClearSavedApiKeyChange={setClearSavedApiKey}
          baseUrl={baseUrl}
          onBaseUrlChange={setBaseUrl}
          model={model}
          onModelChange={setModel}
        />
      </ChecklistItem>

      <ChecklistItem title="YouTube Cookie Source" {...cookie}>
        <CookieSourceSection
          ytDlpPath={ytDlpPath}
          cookieMode={cookieMode}
          cookieBrowser={cookieBrowser}
          onSelectCookieMode={(mode) => {
            setCookieModeTouched(true);
            setCookieMode(mode);
          }}
          onSelectCookieBrowser={(browser) => {
            setCookieModeTouched(true);
            setCookieBrowser(browser);
          }}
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
