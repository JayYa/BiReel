import { AlertTriangle, Clapperboard, RotateCw } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { ToastRegion } from '@ui-sdk/react/toast';
import { useMemo, useState } from 'react';
import { type BiReelApiClient, createApiClient } from './api.js';
import { ApiClientProvider } from './ApiClientProvider.js';
import { type AppStore, AppStoreProvider, createAppStore, useAppStore, useAppStoreSnapshot } from './appStore/index.js';
import { EnvironmentCheckBadge } from './components/EnvironmentCheckBadge.js';
import { SettingsPage } from './components/SettingsPage.js';
import { WorkbenchPage } from './components/WorkbenchPage.js';
import { ButtonIcon } from './components/ButtonIcon.js';
import { useExternalStoreLifecycle } from './externalStoreLifecycle.js';

export type NavTab = 'workbench' | 'settings';

export interface AppProps {
  apiBaseUrl?: string;
  initialTab?: NavTab;
}

function connectAppStore(api: BiReelApiClient): AppStore {
  const store = createAppStore({ api });
  store.start();
  return store;
}

export function App({ apiBaseUrl = '', initialTab = 'workbench' }: AppProps) {
  const [activeTab, setActiveTab] = useState<NavTab>(initialTab);
  const api = useMemo(() => createApiClient(apiBaseUrl), [apiBaseUrl]);
  const store = useExternalStoreLifecycle(api, connectAppStore);
  if (!store) return null;
  return (
    <ApiClientProvider client={api}>
      <AppStoreProvider store={store}>
        <AppShell key={apiBaseUrl} activeTab={activeTab} onSelectTab={setActiveTab} />
      </AppStoreProvider>
    </ApiClientProvider>
  );
}

interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
}

function AppShell({ activeTab, onSelectTab }: AppShellProps) {
  const store = useAppStore();
  const { environmentCheck, environmentCheckError, settings, loadError } = useAppStoreSnapshot();

  return (
    <div className="app">
      <header className="topbar">
        <p className="brand">
          <Clapperboard aria-hidden="true" />
          <strong>BiReel</strong>
        </p>

        <nav aria-label="主导航">
          <Button
            aria-current={activeTab === 'workbench' ? 'page' : undefined}
            onClick={() => onSelectTab('workbench')}
          >
            工作台
          </Button>
          <Button aria-current={activeTab === 'settings' ? 'page' : undefined} onClick={() => onSelectTab('settings')}>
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
            <span className="muted">{environmentCheckError ? '体检失败' : '体检中…'}</span>
          )}
        </div>
      </header>

      <main className="page">
        {loadError && (
          <div role="alert" className="banner" data-tone="failed">
            <p>
              <AlertTriangle aria-hidden="true" />
              {loadError}
            </p>
            <Button onClick={store.loadInitialData}>
              <ButtonIcon icon={RotateCw} />
              重试
            </Button>
          </div>
        )}

        {environmentCheckError && (
          <div role="alert" className="banner" data-tone="failed">
            <p>
              <AlertTriangle aria-hidden="true" />
              环境体检失败：{environmentCheckError}
            </p>
            <Button onClick={store.retryEnvironmentCheck}>
              <ButtonIcon icon={RotateCw} />
              重试体检
            </Button>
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
