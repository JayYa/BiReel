import { AlertTriangle, Clapperboard, LayoutDashboard, Settings } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { ToastRegion } from '@ui-sdk/react/toast';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { FolderPickerAvailability, EnvironmentCheckResult, JobSseEvent, PublicSettings } from '../shared/types.js';
import { type BiReelApiClient, createApiClient } from './api.js';
import { initialJobListState, type JobListInput, reduceJobList, selectJobs } from './jobList.js';
import { EnvironmentCheckBadge } from './components/EnvironmentCheckBadge.js';
import { SettingsPage } from './components/SettingsPage.js';
import { type StartDownloadSelection, WorkbenchPage } from './components/WorkbenchPage.js';
import { subscribeToJobEvents } from './sse.js';

export type NavTab = 'workbench' | 'settings';

export interface AppProps {
  apiBaseUrl?: string;
  initialTab?: NavTab;
}

function jobListInputOf(event: JobSseEvent): JobListInput {
  switch (event.type) {
    case 'snapshot':
      return event;
    case 'job_updated':
      return { type: 'job', job: event.job };
    case 'job_deleted':
      return { type: 'deleted', jobId: event.jobId };
  }
}

export function App({ apiBaseUrl = '', initialTab = 'workbench' }: AppProps) {
  const api = useMemo(() => createApiClient(apiBaseUrl), [apiBaseUrl]);
  const [activeTab, setActiveTab] = useState<NavTab>(initialTab);
  const [environmentCheck, setEnvironmentCheck] = useState<EnvironmentCheckResult | null>(null);
  const [folderPicker, setFolderPicker] = useState<FolderPickerAvailability | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [jobList, dispatchJobList] = useReducer(reduceJobList, initialJobListState);
  const jobs = useMemo(() => selectJobs(jobList), [jobList]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const activeApiRef = useRef<BiReelApiClient | null>(null);
  const settingsRevisionRef = useRef(0);
  const environmentCheckRevisionRef = useRef(0);
  const folderPickerRevisionRef = useRef(0);

  const runGuardedFetch = useCallback(
    async <T,>(
      revisionRef: { current: number },
      task: () => Promise<T>,
      apply: (value: T) => void,
      fallbackMessage: string,
    ): Promise<void> => {
      if (activeApiRef.current !== api) return;
      const revision = revisionRef.current + 1;
      revisionRef.current = revision;
      try {
        const next = await task();
        if (activeApiRef.current !== api || revisionRef.current !== revision) return;
        apply(next);
      } catch (err) {
        if (activeApiRef.current !== api || revisionRef.current !== revision) return;
        setLoadError(err instanceof Error ? err.message : fallbackMessage);
      }
    },
    [api],
  );

  const fetchEnvironmentCheckInto = useCallback(
    (options: { refresh: boolean }) =>
      runGuardedFetch(
        environmentCheckRevisionRef,
        () => api.fetchEnvironmentCheck(options),
        setEnvironmentCheck,
        '环境体检请求失败',
      ),
    [api, runGuardedFetch],
  );
  const reloadEnvironmentCheck = useCallback(
    () => fetchEnvironmentCheckInto({ refresh: false }),
    [fetchEnvironmentCheckInto],
  );
  const recheckFolderPicker = useCallback(
    () =>
      runGuardedFetch(folderPickerRevisionRef, () => api.fetchFolderPicker(), setFolderPicker, '文件夹选择器检测失败'),
    [api, runGuardedFetch],
  );
  const recheckEnvironmentCheckUncached = useCallback(async () => {
    await Promise.all([fetchEnvironmentCheckInto({ refresh: true }), recheckFolderPicker()]);
  }, [fetchEnvironmentCheckInto, recheckFolderPicker]);

  const loadInitialData = useCallback((): Promise<void> => {
    const isActive = () => activeApiRef.current === api;
    if (!isActive()) return Promise.resolve();
    const settingsRevision = settingsRevisionRef.current;
    const environmentCheckRevision = environmentCheckRevisionRef.current + 1;
    environmentCheckRevisionRef.current = environmentCheckRevision;
    const folderPickerRevision = folderPickerRevisionRef.current + 1;
    folderPickerRevisionRef.current = folderPickerRevision;
    return Promise.all([
      api.fetchSettings(),
      api.fetchEnvironmentCheck({ refresh: false }),
      api.fetchFolderPicker(),
      api.fetchJobs(),
    ])
      .then(([nextSettings, nextEnvironmentCheck, nextFolderPicker, nextJobs]) => {
        if (!isActive()) return;
        setLoadError(null);
        if (settingsRevisionRef.current === settingsRevision) {
          setSettings(nextSettings);
        }
        if (environmentCheckRevisionRef.current === environmentCheckRevision) {
          setEnvironmentCheck(nextEnvironmentCheck);
        }
        if (folderPickerRevisionRef.current === folderPickerRevision) {
          setFolderPicker(nextFolderPicker);
        }
        dispatchJobList({ type: 'snapshot', ...nextJobs });
      })
      .catch((err: unknown) => {
        if (!isActive()) return;
        setLoadError(err instanceof Error ? err.message : '加载配置失败');
      });
  }, [api]);

  useEffect(() => {
    activeApiRef.current = api;
    void loadInitialData().catch(() => undefined);
    return () => {
      activeApiRef.current = null;
    };
  }, [api, loadInitialData]);

  useEffect(() => {
    return subscribeToJobEvents(api.getEventsUrl(), (event) => {
      dispatchJobList(jobListInputOf(event));
    });
  }, [api]);

  const handleStartDownload = useCallback(
    async (selection: StartDownloadSelection) => {
      const created = await api.createJob({
        video: selection.video,
        qualityHeight: selection.qualityHeight,
        subtitleTrack: selection.subtitleTrack,
      });
      dispatchJobList({ type: 'job', job: created });
    },
    [api],
  );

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
            onClick={() => setActiveTab('workbench')}
          >
            <LayoutDashboard />
            工作台
          </Button>
          <Button aria-current={activeTab === 'settings' ? 'page' : undefined} onClick={() => setActiveTab('settings')}>
            <Settings />
            设置
          </Button>
        </nav>

        <div>
          {environmentCheck ? (
            <EnvironmentCheckBadge
              environmentCheck={environmentCheck}
              folderPicker={folderPicker}
              settings={settings}
              onOpenSettings={() => setActiveTab('settings')}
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
            <Button onClick={loadInitialData}>重试</Button>
          </div>
        )}

        <div hidden={activeTab !== 'workbench'}>
          <WorkbenchPage
            api={api}
            environmentCheck={environmentCheck}
            settings={settings}
            jobs={jobs}
            dispatchJobList={dispatchJobList}
            onStartDownload={handleStartDownload}
            onNavigateSettings={() => setActiveTab('settings')}
          />
        </div>

        {activeTab === 'settings' && (
          <SettingsPage
            api={api}
            environmentCheck={environmentCheck}
            folderPicker={folderPicker}
            settings={settings}
            onReloadEnvironmentCheck={reloadEnvironmentCheck}
            onRecheckEnvironmentCheckUncached={recheckEnvironmentCheckUncached}
            onSettingsSaved={(updated) => {
              settingsRevisionRef.current += 1;
              setSettings(updated);
            }}
          />
        )}
      </main>

      <ToastRegion aria-label="通知" />
    </div>
  );
}
