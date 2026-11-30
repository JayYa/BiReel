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
import './CookieSourceSection.css';

export interface CookieSourceSectionProps {
  api: BiReelApiClient;
  settings: PublicSettings | null;
  ytDlpPath: string;
  cookieMode: CookieSource['mode'];
  cookieBrowser: SupportedBrowser;
  onSelectCookieMode: (mode: CookieSource['mode']) => void;
  onSelectCookieBrowser: (browser: SupportedBrowser) => void;
}

export function CookieSourceSection({
  api,
  settings,
  ytDlpPath,
  cookieMode,
  cookieBrowser,
  onSelectCookieMode,
  onSelectCookieBrowser,
}: CookieSourceSectionProps) {
  const [testingCookies, setTestingCookies] = useState(false);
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
    setTestingCookies(true);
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
          ) : (
            <span className="pill pill-neutral">未使用</span>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleTestCookies()}
            disabled={testingCookies}
          >
            <ShieldCheck size={15} />
            {testingCookies ? '检测中…' : '检测 Cookies'}
          </button>
        </div>
      </div>

      {showMigrationNotice && (
        <div
          className="inline-feedback inline-feedback-info"
          role="note"
          aria-label="Cookie Source 已迁移"
        >
          <Info size={16} />
          <span>
            BiReel 不再支持上传 cookies.txt，也不再读取 Edge、Chrome 等 Chromium 内核浏览器的 Cookies，原有设置已切换为「不使用」。推荐安装配套扩展（Companion Extension）并选择「扩展同步」，由扩展自动同步 YouTube 登录态。
          </span>
        </div>
      )}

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
            <div className="cookie-mode-title">从 Firefox 读取</div>
            <div className="cookie-mode-desc">由 yt-dlp 直接读取本机 Firefox 中的 YouTube 登录态</div>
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
                const browser = SUPPORTED_BROWSER_OPTIONS.find((option) => option.value === e.target.value)?.value;
                if (!browser) return;
                onSelectCookieBrowser(browser);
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
              Edge、Chrome 等 Chromium 内核浏览器在 Windows 下会锁定并加密 Cookies，请改用「扩展同步」。
            </div>
          </div>
        </div>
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
