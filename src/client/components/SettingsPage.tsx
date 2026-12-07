import { Button } from '@ui-sdk/react/button';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, Save } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type CookieSource,
  type FolderPickerAvailability,
  type EnvironmentCheckResult,
  type PublicSettings,
  type SupportedBrowser,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import { CookieSourceSection } from './settings/CookieSourceSection.js';
import { buildSelectedCookieSource } from './settings/cookieSource.js';
import { DeepSeekSection } from './settings/DeepSeekSection.js';
import { DownloadDirSection } from './settings/DownloadDirSection.js';
import { EnvironmentCheckSection } from './settings/EnvironmentCheckSection.js';

interface SettingsPageProps {
  api: BiReelApiClient;
  environmentCheck: EnvironmentCheckResult | null;
  folderPicker: FolderPickerAvailability | null;
  settings: PublicSettings | null;
  onReloadEnvironmentCheck: () => Promise<void>;
  onRecheckEnvironmentCheckUncached: () => Promise<void>;
  onSettingsSaved: (updated: PublicSettings) => void;
}

export function SettingsPage({
  api,
  environmentCheck,
  folderPicker,
  settings,
  onReloadEnvironmentCheck,
  onRecheckEnvironmentCheckUncached,
  onSettingsSaved,
}: SettingsPageProps) {
  const [defaultDownloadDir, setDefaultDownloadDir] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearSavedApiKey, setClearSavedApiKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_DEEPSEEK_BASE_URL);
  const [model, setModel] = useState(DEFAULT_DEEPSEEK_MODEL);
  const [ytDlpPath, setYtDlpPath] = useState('');
  const [ffmpegPath, setFfmpegPath] = useState('');

  const [cookieMode, setCookieMode] = useState<CookieSource['mode']>('none');
  const [cookieBrowser, setCookieBrowser] = useState<SupportedBrowser>('firefox');
  const [cookieModeTouched, setCookieModeTouched] = useState(false);
  const [prevSettings, setPrevSettings] = useState<PublicSettings | null>(null);

  const [saveError, setSaveError] = useState<string | null>(null);

  if (settings && settings !== prevSettings) {
    setPrevSettings(settings);
    setDefaultDownloadDir(settings.defaultDownloadDir);
    setBaseUrl(settings.deepseek.baseUrl || DEFAULT_DEEPSEEK_BASE_URL);
    setModel(settings.deepseek.model || DEFAULT_DEEPSEEK_MODEL);
    setYtDlpPath(settings.binaries.ytDlpPath);
    setFfmpegPath(settings.binaries.ffmpegPath);
    if (!cookieModeTouched) {
      setCookieMode(settings.cookieSource.mode);
      if (settings.cookieSource.mode === 'browser') {
        setCookieBrowser(settings.cookieSource.browser);
      }
    }
    setApiKeyInput('');
    setClearSavedApiKey(false);
  }

  const handleSave = async (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (!event.currentTarget.closest('form')?.reportValidity()) return;
    setSaveError(null);

    try {
      const deepseekPatch: { apiKey?: string; baseUrl?: string; model?: string } = {
        baseUrl: baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL,
        model: model.trim() || DEFAULT_DEEPSEEK_MODEL,
      };
      if (clearSavedApiKey && !apiKeyInput.trim()) {
        deepseekPatch.apiKey = '';
      } else if (apiKeyInput.trim()) {
        deepseekPatch.apiKey = apiKeyInput.trim();
      }

      const updated = await api.updateSettings({
        defaultDownloadDir: defaultDownloadDir.trim(),
        deepseek: deepseekPatch,
        binaries: {
          ytDlpPath: ytDlpPath.trim(),
          ffmpegPath: ffmpegPath.trim(),
        },
        cookieSource: buildSelectedCookieSource(cookieMode, cookieBrowser),
      });
      setCookieModeTouched(false);
      onSettingsSaved(updated);
      setApiKeyInput('');
      setClearSavedApiKey(false);
      toast.success('设置已保存');
      await onReloadEnvironmentCheck();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存设置失败');
    }
  };

  return (
    <form className="stack" onSubmit={(event) => event.preventDefault()}>
      <EnvironmentCheckSection
        environmentCheck={environmentCheck}
        onRecheckEnvironmentCheckUncached={onRecheckEnvironmentCheckUncached}
        ytDlpPath={ytDlpPath}
        onYtDlpPathChange={setYtDlpPath}
        ffmpegPath={ffmpegPath}
        onFfmpegPathChange={setFfmpegPath}
      />

      <DownloadDirSection
        api={api}
        folderPicker={folderPicker}
        settings={settings}
        defaultDownloadDir={defaultDownloadDir}
        onDefaultDownloadDirChange={setDefaultDownloadDir}
        onError={setSaveError}
      />

      <DeepSeekSection
        api={api}
        settings={settings}
        apiKeyInput={apiKeyInput}
        onApiKeyInputChange={setApiKeyInput}
        clearSavedApiKey={clearSavedApiKey}
        onClearSavedApiKeyChange={setClearSavedApiKey}
        baseUrl={baseUrl}
        onBaseUrlChange={setBaseUrl}
        model={model}
        onModelChange={setModel}
      />

      <CookieSourceSection
        api={api}
        settings={settings}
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

      {saveError && (
        <p role="alert">
          <AlertCircle />
          {saveError}
        </p>
      )}
      <Button type="submit" data-variant="solid" onClick={handleSave}>
        <Save />
        保存设置
      </Button>
    </form>
  );
}
