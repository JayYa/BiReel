import { AlertTriangle, PanelsTopLeft, SlidersHorizontal, RotateCw } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { ToastRegion } from '@ui-sdk/react/toast';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { type BiReelApiClient, createApiClient } from './api.js';
import { type AppStore, AppStoreProvider, createAppStore, useAppStore, useAppStoreSnapshot } from './appStore/index.js';
import { EnvironmentCheckBadge } from './components/EnvironmentCheckBadge.js';
import { SettingsPage } from './components/SettingsPage.js';
import { ThemeToggle } from './components/ThemeToggle.js';
import { WorkbenchPage } from './components/WorkbenchPage.js';
import { ButtonIcon } from './components/ButtonIcon.js';

export type NavTab = 'workbench' | 'settings';

export interface AppProps {
  apiBaseUrl?: string;
  initialTab?: NavTab;
}

function createStoreHolder() {
  const listeners = new Set<() => void>();
  let current: { api: BiReelApiClient; store: AppStore } | null = null;
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: (api: BiReelApiClient): (() => void) => {
      const store = createAppStore({ api });
      store.start();
      current = { api, store };
      for (const listener of listeners) listener();
      return () => store.dispose();
    },
  };
}

function useConnectedAppStore(api: BiReelApiClient): AppStore | null {
  const [holder] = useState(createStoreHolder);
  useEffect(() => holder.connect(api), [holder, api]);
  const active = useSyncExternalStore(holder.subscribe, holder.getSnapshot);
  return active?.api === api ? active.store : null;
}

export function App({ apiBaseUrl = '', initialTab = 'workbench' }: AppProps) {
  const [activeTab, setActiveTab] = useState<NavTab>(initialTab);
  const api = useMemo(() => createApiClient(apiBaseUrl), [apiBaseUrl]);
  const store = useConnectedAppStore(api);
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
  const { environmentCheck, environmentCheckError, settings, loadError } = useAppStoreSnapshot();

  const notices = (
    <>
      {loadError !== null && <ErrorBanner message={loadError} retry={store.loadInitialData} label="重试" />}
      {environmentCheckError !== null && (
        <ErrorBanner
          message={`环境体检失败：${environmentCheckError}`}
          retry={store.retryEnvironmentCheck}
          label="重试体检"
        />
      )}
    </>
  );
  return (
    <div className="app" data-tab={activeTab}>
      <header className="topbar">
        <p className="brand">
          <img src="/favicon.svg" alt="" width="37" height="37" />
          <strong>BiReel</strong>
        </p>

        <nav aria-label="主导航">
          <Button
            aria-current={activeTab === 'workbench' ? 'page' : undefined}
            onClick={() => onSelectTab('workbench')}
          >
            <PanelsTopLeft aria-hidden="true" />
            工作台
          </Button>
          <Button aria-current={activeTab === 'settings' ? 'page' : undefined} onClick={() => onSelectTab('settings')}>
            <SlidersHorizontal aria-hidden="true" />
            设置
          </Button>
        </nav>

        <div className="topbar-status">
          {environmentCheck ? (
            <EnvironmentCheckBadge
              environmentCheck={environmentCheck}
              settings={settings}
              onOpenSettings={() => onSelectTab('settings')}
            />
          ) : (
            <span className="muted">{environmentCheckError !== null ? '体检失败' : '体检中…'}</span>
          )}
          <ThemeToggle />
        </div>
      </header>

      <main className="page">
        <div className="workbench-host" hidden={activeTab !== 'workbench'}>
          <WorkbenchPage onNavigateSettings={() => onSelectTab('settings')}>
            {activeTab === 'workbench' && notices}
          </WorkbenchPage>
        </div>

        {activeTab === 'settings' && (
          <>
            {notices}
            <SettingsPage />
          </>
        )}
      </main>

      <ToastRegion aria-label="通知" />
    </div>
  );
}

function ErrorBanner({ message, retry, label }: { message: string; retry: () => Promise<void>; label: string }) {
  return (
    <div role="alert" className="banner" data-tone="failed">
      <p>
        <AlertTriangle aria-hidden="true" />
        {message}
      </p>
      <Button onClick={retry}>
        <ButtonIcon icon={RotateCw} />
        {label}
      </Button>
    </div>
  );
}
