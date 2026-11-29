import { AlertCircle, CheckCircle2, Cookie, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import {
  SUPPORTED_BROWSER_OPTIONS,
  type CookiesTestResponse,
  type CookieSource,
  type PublicSettings,
  type SupportedBrowser,
} from '../../../shared/types.js';
import type { BiReelApiClient } from '../../api.js';
import { CookieFilePanel } from './CookieFilePanel.js';
import { CookieTestFeedback } from './CookieTestFeedback.js';
import { SyncedCookiesPanel } from './SyncedCookiesPanel.js';
import { buildSelectedCookieSource, getBrowserLabel, readFileText } from './cookieSource.js';
import type { SettingsFeedback } from './settingsFeedback.js';

export interface CookieSourceSectionProps {
  api: BiReelApiClient;
  settings: PublicSettings | null;
  ytDlpPath: string;
  cookieMode: CookieSource['mode'];
  cookieBrowser: SupportedBrowser;
  onSelectCookieMode: (mode: CookieSource['mode']) => void;
  onSelectCookieBrowser: (browser: SupportedBrowser) => void;
  onCookieSettingsSaved: (updated: PublicSettings, mode: CookieSource['mode']) => void;
}

export function CookieSourceSection({
  api,
  settings,
  ytDlpPath,
  cookieMode,
  cookieBrowser,
  onSelectCookieMode,
  onSelectCookieBrowser,
  onCookieSettingsSaved,
}: CookieSourceSectionProps) {
  const [uploadingCookies, setUploadingCookies] = useState(false);
  const [clearingCookies, setClearingCookies] = useState(false);
  const [testingCookies, setTestingCookies] = useState(false);
  const [cookieUploadFeedback, setCookieUploadFeedback] = useState<SettingsFeedback | null>(null);
  const [cookieTestResult, setCookieTestResult] = useState<CookiesTestResponse | null>(null);

  const selectCookieMode = (mode: CookieSource['mode']) => {
    onSelectCookieMode(mode);
    setCookieTestResult(null);
  };

  const handleUploadCookieFile = async (file: File) => {
    setUploadingCookies(true);
    setCookieUploadFeedback(null);
    setCookieTestResult(null);
    try {
      const content = await readFileText(file);
      const updated = await api.uploadCookies({
        fileName: file.name || 'cookies.txt',
        content,
      });
      onCookieSettingsSaved(updated, 'file');
      const savedName =
        updated.cookieSource.mode === 'file' ? updated.cookieSource.fileName : file.name;
      setCookieUploadFeedback({
        type: 'success',
        text: `已托管保存 ${savedName} 并切换为文件模式，重启服务后将自动保留。`,
      });
    } catch (err) {
      setCookieUploadFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '上传 cookies.txt 失败',
      });
    } finally {
      setUploadingCookies(false);
    }
  };

  const handleClearCookies = async () => {
    setClearingCookies(true);
    setCookieUploadFeedback(null);
    setCookieTestResult(null);
    try {
      const updated = await api.clearCookies();
      onCookieSettingsSaved(updated, updated.cookieSource.mode);
      setCookieUploadFeedback({
        type: 'success',
        text: '已清除托管的 cookies.txt，并切回「不使用」模式。',
      });
    } catch (err) {
      setCookieUploadFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '清除 cookies.txt 失败',
      });
    } finally {
      setClearingCookies(false);
    }
  };

  const handleTestCookies = async () => {
    setTestingCookies(true);
    setCookieTestResult(null);
    try {
      const result = await api.testCookies({
        cookieSource: buildSelectedCookieSource(cookieMode, cookieBrowser, settings),
        ...(ytDlpPath.trim() ? { ytDlpPath: ytDlpPath.trim() } : {}),
      });
      setCookieTestResult(result);
    } catch (err) {
      setCookieTestResult({
        ok: false,
        mode: cookieMode,
        message: err instanceof Error ? err.message : 'Cookies 有效性检测失败',
        latencyMs: 0,
      });
    } finally {
      setTestingCookies(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <Cookie size={17} />
            YouTube Cookie Source
          </h2>
          <p className="card-subtitle">
            用于应对 YouTube 登录校验或人机风控；配置后将自动应用于所有解析与下载任务，无需手填本地路径
          </p>
        </div>
        <div className="cookie-header-actions">
          {settings?.cookieSource.mode === 'browser' ? (
            <span className="pill pill-success">
              浏览器：{getBrowserLabel(settings.cookieSource.browser)}
            </span>
          ) : settings?.cookieSource.mode === 'extension' ? (
            <span className="pill pill-success">扩展同步</span>
          ) : settings?.cookieSource.mode === 'file' ? (
            <span className="pill pill-success">已上传 cookies.txt</span>
          ) : (
            <span className="pill pill-neutral">未使用</span>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleTestCookies()}
            disabled={testingCookies || uploadingCookies || clearingCookies}
          >
            <ShieldCheck size={15} />
            {testingCookies ? '检测中…' : '检测 Cookies'}
          </button>
        </div>
      </div>

      <div className="cookie-mode-grid" role="radiogroup" aria-label="YouTube Cookie Source 模式">
        <label
          className={`cookie-mode-option ${cookieMode === 'none' ? 'cookie-mode-option-active' : ''}`}
        >
          <input
            type="radio"
            name="cookie-source-mode"
            value="none"
            checked={cookieMode === 'none'}
            onChange={() => {
              selectCookieMode('none');
            }}
          />
          <div>
            <div className="cookie-mode-title">不使用</div>
            <div className="cookie-mode-desc">默认匿名访问，不向 yt-dlp 传递额外 Cookies 参数</div>
          </div>
        </label>

        <label
          className={`cookie-mode-option ${cookieMode === 'extension' ? 'cookie-mode-option-active' : ''}`}
        >
          <input
            type="radio"
            name="cookie-source-mode"
            value="extension"
            checked={cookieMode === 'extension'}
            onChange={() => {
              selectCookieMode('extension');
            }}
          />
          <div>
            <div className="cookie-mode-title">
              扩展同步 <span className="pill pill-success">推荐</span>
            </div>
            <div className="cookie-mode-desc">由配套扩展自动同步浏览器中的 YouTube 登录态</div>
          </div>
        </label>

        <label
          className={`cookie-mode-option ${cookieMode === 'browser' ? 'cookie-mode-option-active' : ''}`}
        >
          <input
            type="radio"
            name="cookie-source-mode"
            value="browser"
            checked={cookieMode === 'browser'}
            onChange={() => {
              selectCookieMode('browser');
            }}
          />
          <div>
            <div className="cookie-mode-title">从本机浏览器读取</div>
            <div className="cookie-mode-desc">下拉选择已登录 YouTube 的浏览器自动读取登录态</div>
          </div>
        </label>

        <label
          className={`cookie-mode-option ${cookieMode === 'file' ? 'cookie-mode-option-active' : ''}`}
        >
          <input
            type="radio"
            name="cookie-source-mode"
            value="file"
            checked={cookieMode === 'file'}
            onChange={() => {
              selectCookieMode('file');
            }}
          />
          <div>
            <div className="cookie-mode-title">上传 cookies.txt</div>
            <div className="cookie-mode-desc">拖拽或点击上传导出的 Netscape 格式文件，由本机安全托管</div>
          </div>
        </label>
      </div>

      {cookieMode === 'extension' && (
        <SyncedCookiesPanel api={api} syncedCookies={settings?.syncedCookies ?? null} />
      )}

      {cookieMode === 'browser' && (
        <div className="cookie-panel">
          <div className="field">
            <label htmlFor="cookie-browser-select">选择浏览器</label>
            <select
              id="cookie-browser-select"
              className="input"
              value={cookieBrowser}
              onChange={(e) => {
                onSelectCookieBrowser(e.target.value as SupportedBrowser);
                setCookieTestResult(null);
              }}
            >
              {SUPPORTED_BROWSER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <div className="field-hint">
              提示：Windows 下新版 Edge / Chrome 在运行中或启用 App-Bound Encryption 时可能拒绝读取，若检测失败可直接切换为「上传 cookies.txt」模式。
            </div>
          </div>
        </div>
      )}

      {cookieMode === 'file' && (
        <CookieFilePanel
          settings={settings}
          uploadingCookies={uploadingCookies}
          clearingCookies={clearingCookies}
          onUploadFile={handleUploadCookieFile}
          onClear={() => void handleClearCookies()}
        />
      )}

      {cookieUploadFeedback && (
        <div
          className={`inline-feedback ${
            cookieUploadFeedback.type === 'success'
              ? 'inline-feedback-success'
              : 'inline-feedback-error'
          }`}
          role="status"
        >
          {cookieUploadFeedback.type === 'success' ? (
            <CheckCircle2 size={16} />
          ) : (
            <AlertCircle size={16} />
          )}
          <span>{cookieUploadFeedback.text}</span>
        </div>
      )}

      {cookieTestResult && (
        <CookieTestFeedback
          cookieTestResult={cookieTestResult}
          onSwitchToFileMode={() => selectCookieMode('file')}
        />
      )}
    </section>
  );
}
