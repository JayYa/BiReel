import { AlertCircle, CheckCircle2, Save } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type CookieSource,
  type HealthResponse,
  type PublicSettings,
  type SupportedBrowser,
} from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import { CookieSourceSection } from './settings/CookieSourceSection.js';
import { buildSelectedCookieSource } from './settings/cookieSource.js';
import { DeepSeekSection } from './settings/DeepSeekSection.js';
import { DownloadDirSection } from './settings/DownloadDirSection.js';
import { EnvironmentCheckSection } from './settings/EnvironmentCheckSection.js';
import type { SettingsFeedback } from './settings/settingsFeedback.js';

interface SettingsPageProps {
  api: BiReelApiClient;
  health: HealthResponse | null;
  settings: PublicSettings | null;
  healthLoading: boolean;
  onRefreshHealth: () => Promise<void>;
  onSettingsSaved: (updated: PublicSettings) => void;
}

export function SettingsPage({
  api,
  health,
  settings,
  healthLoading,
  onRefreshHealth,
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
  const [cookieBrowser, setCookieBrowser] = useState<SupportedBrowser>('edge');
  const [cookieModeTouched, setCookieModeTouched] = useState(false);
  const [prevSettings, setPrevSettings] = useState<PublicSettings | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<SettingsFeedback | null>(null);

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

  const handleCookieSettingsSaved = (updated: PublicSettings, mode: CookieSource['mode']) => {
    setCookieModeTouched(false);
    onSettingsSaved(updated);
    setCookieMode(mode);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSaveFeedback(null);

    if (cookieMode === 'file' && settings?.cookieSource.mode !== 'file') {
      setSaveFeedback({
        type: 'error',
        text: '请先拖拽或选择上传 cookies.txt 文件，再保存设置。',
      });
      return;
    }

    setSaving(true);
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
        cookieSource: buildSelectedCookieSource(cookieMode, cookieBrowser, settings),
      });
      setCookieModeTouched(false);
      onSettingsSaved(updated);
      setApiKeyInput('');
      setClearSavedApiKey(false);
      setSaveFeedback({ type: 'success', text: '设置已保存，服务重启后将自动恢复。' });
      await onRefreshHealth();
    } catch (err) {
      setSaveFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存设置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="page-stack" onSubmit={(event) => void handleSubmit(event)}>
      <EnvironmentCheckSection
        health={health}
        healthLoading={healthLoading}
        onRefreshHealth={onRefreshHealth}
        ytDlpPath={ytDlpPath}
        onYtDlpPathChange={setYtDlpPath}
        ffmpegPath={ffmpegPath}
        onFfmpegPathChange={setFfmpegPath}
      />

      <DownloadDirSection
        api={api}
        health={health}
        settings={settings}
        defaultDownloadDir={defaultDownloadDir}
        onDefaultDownloadDirChange={setDefaultDownloadDir}
        onFeedback={setSaveFeedback}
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
        onCookieSettingsSaved={handleCookieSettingsSaved}
      />

      <div className="save-bar">
        <div className="save-bar-status">
          {saveFeedback && (
            <div
              className={`inline-feedback ${
                saveFeedback.type === 'success' ? 'inline-feedback-success' : 'inline-feedback-error'
              }`}
              role="status"
            >
              {saveFeedback.type === 'success' ? (
                <CheckCircle2 size={16} />
              ) : (
                <AlertCircle size={16} />
              )}
              <span>{saveFeedback.text}</span>
            </div>
          )}
        </div>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          <Save size={15} />
          {saving ? '保存中…' : '保存设置'}
        </button>
      </div>
    </form>
  );
}
