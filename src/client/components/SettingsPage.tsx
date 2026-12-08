import { Button } from '@ui-sdk/react/button';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, Save } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import { type CookieSource, type PublicSettings, type SupportedBrowser } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import { useAppStore, useAppStoreSnapshot } from '../appStore/index.js';
import { CookieSourceSection } from './settings/CookieSourceSection.js';
import { buildSelectedCookieSource } from './settings/cookieSource.js';
import { DeepSeekSection } from './settings/DeepSeekSection.js';
import { DownloadDirSection } from './settings/DownloadDirSection.js';
import { EnvironmentCheckSection } from './settings/EnvironmentCheckSection.js';

interface SettingsPageProps {
  api: BiReelApiClient;
}

export function SettingsPage({ api }: SettingsPageProps) {
  const store = useAppStore();
  const { environmentCheck, settings } = useAppStoreSnapshot();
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
  const [prevSettings, setPrevSettings] = useState<PublicSettings | null>(null);

  const [saveError, setSaveError] = useState<string | null>(null);

  if (settings && settings !== prevSettings) {
    setPrevSettings(settings);
    setDefaultDownloadDir(settings.defaultDownloadDir);
    setBaseUrl(settings.deepseek.baseUrl);
    setModel(settings.deepseek.model);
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
      await store.saveSettings({
        defaultDownloadDir: defaultDownloadDir.trim(),
        deepseek: { apiKey: apiKeyInput, baseUrl, model, clearApiKey: clearSavedApiKey },
        binaries: {
          ytDlpPath: ytDlpPath.trim(),
          ffmpegPath: ffmpegPath.trim(),
        },
        cookieSource: buildSelectedCookieSource(cookieMode, cookieBrowser),
      });
      setCookieModeTouched(false);
      setApiKeyInput('');
      setClearSavedApiKey(false);
      toast.success('设置已保存');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存设置失败');
    }
  };

  return (
    <form className="stack" onSubmit={(event) => event.preventDefault()}>
      <EnvironmentCheckSection
        environmentCheck={environmentCheck}
        onRecheckEnvironmentCheckUncached={store.recheckEnvironmentCheckUncached}
        ytDlpPath={ytDlpPath}
        onYtDlpPathChange={setYtDlpPath}
        ffmpegPath={ffmpegPath}
        onFfmpegPathChange={setFfmpegPath}
      />

      <DownloadDirSection
        api={api}
        settings={settings}
        defaultDownloadDir={defaultDownloadDir}
        onDefaultDownloadDirChange={setDefaultDownloadDir}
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
