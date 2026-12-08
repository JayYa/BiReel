import { AlertTriangle, Clapperboard, LayoutDashboard, Settings } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { ToastRegion } from '@ui-sdk/react/toast';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createApiClient } from './api.js';
import { type AppStore, AppStoreProvider, createAppStore, useAppStore, useAppStoreSnapshot } from './appStore/index.js';
import { EnvironmentCheckBadge } from './components/EnvironmentCheckBadge.js';
import { SettingsPage } from './components/SettingsPage.js';
import { WorkbenchPage } from './components/WorkbenchPage.js';

export type NavTab = 'workbench' | 'settings';

export interface AppProps {
  apiBaseUrl?: string;
  initialTab?: NavTab;
}

interface ActiveStore {
  apiBaseUrl: string;
  store: AppStore;
}

function createStoreHolder() {
  const listeners = new Set<() => void>();
  let current: ActiveStore | null = null;
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: (apiBaseUrl: string): (() => void) => {
      const store = createAppStore({ api: createApiClient(apiBaseUrl) });
      store.start();
      current = { apiBaseUrl, store };
      for (const listener of listeners) listener();
      return () => store.dispose();
    },
  };
}

function useAppStoreLifecycle(apiBaseUrl: string): AppStore | null {
  const [holder] = useState(createStoreHolder);
  useEffect(() => holder.connect(apiBaseUrl), [holder, apiBaseUrl]);
  const active = useSyncExternalStore(holder.subscribe, holder.getSnapshot);
  return active?.apiBaseUrl === apiBaseUrl ? active.store : null;
}

export function App({ apiBaseUrl = '', initialTab = 'workbench' }: AppProps) {
  const [activeTab, setActiveTab] = useState<NavTab>(initialTab);
  const store = useAppStoreLifecycle(apiBaseUrl);
  if (!store) return null;
  return (
    <AppStoreProvider store={store}>
      <AppShell key={apiBaseUrl} activeTab={activeTab} onSelectTab={setActiveTab} />
    </AppStoreProvider>
  );
}

interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
}

function AppShell({ activeTab, onSelectTab }: AppShellProps) {
  const store = useAppStore();
  const { environmentCheck, settings, loadError } = useAppStoreSnapshot();

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <p>
            <Clapperboard aria-hidden="true" />
            <strong>BiReel</strong>
          </p>
          <p>YouTube 双语字幕视频下载</p>
        </div>

        <nav aria-label="主导航">
          <Button
            aria-current={activeTab === 'workbench' ? 'page' : undefined}
            onClick={() => onSelectTab('workbench')}
          >
            <LayoutDashboard />
            工作台
          </Button>
          <Button aria-current={activeTab === 'settings' ? 'page' : undefined} onClick={() => onSelectTab('settings')}>
            <Settings />
            设置
          </Button>
        </nav>

        <div>
          {environmentCheck ? (
            <EnvironmentCheckBadge
              environmentCheck={environmentCheck}
              settings={settings}
              onOpenSettings={() => onSelectTab('settings')}
            />
          ) : (
            <span>体检中…</span>
          )}
        </div>
      </header>

      <main className="stack">
        {loadError && (
          <div role="alert">
            <p>
              <AlertTriangle aria-hidden="true" />
              {loadError}
            </p>
            <Button onClick={store.loadInitialData}>重试</Button>
          </div>
        )}

        <div hidden={activeTab !== 'workbench'}>
          <WorkbenchPage onNavigateSettings={() => onSelectTab('settings')} />
        </div>

        {activeTab === 'settings' && <SettingsPage />}
      </main>

      <ToastRegion aria-label="通知" />
    </div>
  );
}
