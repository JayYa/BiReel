import { AlertTriangle, CheckCircle2, Clapperboard, LayoutDashboard, Settings } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HealthResponse, PublicSettings } from '../shared/types.js';
import { createApiClient } from './api.js';
import { SettingsPage } from './components/SettingsPage.js';
import { WorkbenchPage } from './components/WorkbenchPage.js';

export type NavTab = 'workbench' | 'settings';

export interface AppProps {
  apiBaseUrl?: string;
  initialTab?: NavTab;
}

export function App({ apiBaseUrl = '', initialTab = 'workbench' }: AppProps) {
  const api = useMemo(() => createApiClient(apiBaseUrl), [apiBaseUrl]);
  const [activeTab, setActiveTab] = useState<NavTab>(initialTab);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const nextHealth = await api.fetchHealth();
      setHealth(nextHealth);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '环境体检请求失败');
    } finally {
      setHealthLoading(false);
    }
  }, [api]);

  const loadInitialData = useCallback(async () => {
    setLoadError(null);
    setHealthLoading(true);
    try {
      const [nextSettings, nextHealth] = await Promise.all([
        api.fetchSettings(),
        api.fetchHealth(),
      ]);
      setSettings(nextSettings);
      setHealth(nextHealth);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载配置失败');
    } finally {
      setHealthLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">
              <Clapperboard size={18} />
            </div>
            <div>
              <div className="brand-name">BiReel</div>
              <div className="brand-tagline">YouTube 双语字幕视频下载</div>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="主导航">
            <button
              type="button"
              className={`nav-tab ${activeTab === 'workbench' ? 'nav-tab-active' : ''}`}
              aria-current={activeTab === 'workbench' ? 'page' : undefined}
              onClick={() => setActiveTab('workbench')}
            >
              <LayoutDashboard size={15} />
              工作台
            </button>
            <button
              type="button"
              className={`nav-tab ${activeTab === 'settings' ? 'nav-tab-active' : ''}`}
              aria-current={activeTab === 'settings' ? 'page' : undefined}
              onClick={() => setActiveTab('settings')}
            >
              <Settings size={15} />
              设置
            </button>
          </nav>

          <div className="topbar-status">
            {health ? (
              health.status === 'ready' ? (
                <span className="pill pill-success">
                  <CheckCircle2 size={13} />
                  环境就绪
                </span>
              ) : (
                <button
                  type="button"
                  className="pill pill-warning pill-clickable"
                  onClick={() => setActiveTab('settings')}
                >
                  <AlertTriangle size={13} />
                  环境待配置
                </button>
              )
            ) : (
              <span className="pill pill-neutral">体检中…</span>
            )}
          </div>
        </div>
      </header>

      <main className="main-container">
        {loadError && (
          <div className="alert-banner alert-banner-danger" role="alert">
            <div className="alert-banner-content">
              <AlertTriangle size={18} />
              <span>{loadError}</span>
            </div>
            <button type="button" className="btn btn-secondary" onClick={() => void loadInitialData()}>
              重试
            </button>
          </div>
        )}

        {activeTab === 'workbench' ? (
          <WorkbenchPage
            api={api}
            health={health}
            settings={settings}
            onNavigateSettings={() => setActiveTab('settings')}
          />
        ) : (
          <SettingsPage
            api={api}
            health={health}
            settings={settings}
            healthLoading={healthLoading}
            onRefreshHealth={refreshHealth}
            onSettingsSaved={(updated) => setSettings(updated)}
          />
        )}
      </main>
    </div>
  );
}
