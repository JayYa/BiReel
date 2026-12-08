import { Button } from '@ui-sdk/react/button';
import { toast } from '@ui-sdk/react/toast';
import { AlertCircle, Save } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import { type CookieSource, type PublicSettings, type SupportedBrowser } from '../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../appStore/index.js';
import { CookieSourceSection } from './settings/CookieSourceSection.js';
import { buildSelectedCookieSource } from './settings/cookieSource.js';
import { DeepSeekSection } from './settings/DeepSeekSection.js';
import { DownloadDirSection } from './settings/DownloadDirSection.js';
import { EnvironmentCheckSection } from './settings/EnvironmentCheckSection.js';

export function SettingsPage() {
  const store = useAppStore();
  const { settings } = useAppStoreSnapshot();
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
    <form className="stack" onSubmit={(event) => event.preventDefault()}>
      <EnvironmentCheckSection
        ytDlpPath={ytDlpPath}
        onYtDlpPathChange={setYtDlpPath}
        ffmpegPath={ffmpegPath}
        onFfmpegPathChange={setFfmpegPath}
      />

      <DownloadDirSection defaultDownloadDir={defaultDownloadDir} onDefaultDownloadDirChange={setDefaultDownloadDir} />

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
