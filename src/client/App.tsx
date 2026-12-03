import { AlertTriangle, CheckCircle2, Clapperboard, LayoutDashboard, Settings } from 'lucide-react';
import { Button } from '@ui-sdk/react/button';
import { ToastRegion } from '@ui-sdk/react/toast';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { HealthResponse, JobSseEvent, PublicSettings } from '../shared/types.js';
import { createApiClient } from './api.js';
import { initialJobListState, type JobListInput, reduceJobList, selectJobs } from './jobList.js';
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
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [jobList, dispatchJobList] = useReducer(reduceJobList, initialJobListState);
  const jobs = useMemo(() => selectJobs(jobList), [jobList]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const settingsMutatedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshHealth = useCallback(async () => {
    if (!mountedRef.current) return;
    try {
      const nextHealth = await api.fetchHealth();
      if (!mountedRef.current) return;
      setHealth(nextHealth);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : '环境体检请求失败');
    }
  }, [api]);

  const loadInitialData = useCallback(async () => {
    if (!mountedRef.current) return;
    try {
      const [nextSettings, nextHealth, nextJobs] = await Promise.all([
        api.fetchSettings(),
        api.fetchHealth(),
        api.fetchJobs(),
      ]);
      if (!mountedRef.current) return;
      setLoadError(null);
      setSettings(nextSettings);
      setHealth(nextHealth);
      dispatchJobList({ type: 'snapshot', ...nextJobs });
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : '加载配置失败');
    }
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    settingsMutatedRef.current = false;
    void Promise.all([api.fetchSettings(), api.fetchHealth(), api.fetchJobs()])
      .then(([nextSettings, nextHealth, nextJobs]) => {
        if (cancelled) return;
        setLoadError(null);
        if (!settingsMutatedRef.current) {
          setSettings(nextSettings);
        }
        setHealth(nextHealth);
        dispatchJobList({ type: 'snapshot', ...nextJobs });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : '加载配置失败');
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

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

  const handleOpenVideoFolder = useCallback(
    async (jobId: string) => {
      await api.openVideoFolder(jobId);
    },
    [api],
  );

  const handleCancelJob = useCallback(
    async (jobId: string) => {
      const updated = await api.cancelJob(jobId);
      dispatchJobList({ type: 'job', job: updated });
    },
    [api],
  );

  const handleRetryDownload = useCallback(
    async (jobId: string) => {
      const updated = await api.retryJobDownload(jobId);
      dispatchJobList({ type: 'job', job: updated });
    },
    [api],
  );

  const handleRetryTranslation = useCallback(
    async (jobId: string) => {
      const updated = await api.retryJobTranslation(jobId);
      dispatchJobList({ type: 'job', job: updated });
    },
    [api],
  );

  const handleDeleteJob = useCallback(
    async (jobId: string, options: { deleteFiles: boolean }) => {
      await api.deleteJob(jobId, options);
      dispatchJobList({ type: 'deleted', jobId });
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
          {health ? (
            health.status === 'ready' ? (
              <span>
                <CheckCircle2 aria-hidden="true" />
                环境就绪
              </span>
            ) : (
              <Button onClick={() => setActiveTab('settings')}>
                <AlertTriangle aria-hidden="true" />
                环境待配置
              </Button>
            )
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

        {activeTab === 'workbench' ? (
          <WorkbenchPage
            api={api}
            health={health}
            settings={settings}
            jobs={jobs}
            onStartDownload={handleStartDownload}
            onOpenVideoFolder={handleOpenVideoFolder}
            onCancelJob={handleCancelJob}
            onRetryDownload={handleRetryDownload}
            onRetryTranslation={handleRetryTranslation}
            onDeleteJob={handleDeleteJob}
            onNavigateSettings={() => setActiveTab('settings')}
          />
        ) : (
          <SettingsPage
            api={api}
            health={health}
            settings={settings}
            onRefreshHealth={refreshHealth}
            onSettingsSaved={(updated) => {
              settingsMutatedRef.current = true;
              setSettings(updated);
            }}
          />
        )}
      </main>

      <ToastRegion aria-label="通知" />
    </div>
  );
}
