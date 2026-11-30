import { AlertTriangle, CheckCircle2, Clapperboard, LayoutDashboard, Settings } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HealthResponse, Job, JobSseEvent, PublicSettings } from '../shared/types.js';
import { createApiClient } from './api.js';
import { SettingsPage } from './components/SettingsPage.js';
import { type StartDownloadSelection, WorkbenchPage } from './components/WorkbenchPage.js';
import { subscribeToJobEvents } from './sse.js';

export type NavTab = 'workbench' | 'settings';

export interface AppProps {
  apiBaseUrl?: string;
  initialTab?: NavTab;
}

function applyJobEvent(current: Job[], event: JobSseEvent): Job[] {
  if (event.type === 'snapshot') {
    return event.jobs;
  }
  if (event.type === 'job_deleted') {
    return current.filter((job) => job.id !== event.jobId);
  }
  const index = current.findIndex((job) => job.id === event.job.id);
  if (index === -1) {
    return [event.job, ...current];
  }
  const next = [...current];
  next[index] = event.job;
  return next;
}

export function App({ apiBaseUrl = '', initialTab = 'workbench' }: AppProps) {
  const api = useMemo(() => createApiClient(apiBaseUrl), [apiBaseUrl]);
  const [activeTab, setActiveTab] = useState<NavTab>(initialTab);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [startingDownload, setStartingDownload] = useState(false);
  const [healthLoading, setHealthLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const jobsMutatedRef = useRef(false);
  const settingsMutatedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshHealth = useCallback(async () => {
    if (!mountedRef.current) return;
    setHealthLoading(true);
    try {
      const nextHealth = await api.fetchHealth();
      if (!mountedRef.current) return;
      setHealth(nextHealth);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : '环境体检请求失败');
    } finally {
      if (mountedRef.current) {
        setHealthLoading(false);
      }
    }
  }, [api]);

  const loadInitialData = useCallback(async () => {
    if (!mountedRef.current) return;
    setLoadError(null);
    setHealthLoading(true);
    try {
      const [nextSettings, nextHealth, nextJobs] = await Promise.all([
        api.fetchSettings(),
        api.fetchHealth(),
        api.fetchJobs(),
      ]);
      if (!mountedRef.current) return;
      setSettings(nextSettings);
      setHealth(nextHealth);
      setJobs(nextJobs.jobs);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(err instanceof Error ? err.message : '加载配置失败');
    } finally {
      if (mountedRef.current) {
        setHealthLoading(false);
      }
    }
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    jobsMutatedRef.current = false;
    settingsMutatedRef.current = false;
    void Promise.all([api.fetchSettings(), api.fetchHealth(), api.fetchJobs()])
      .then(([nextSettings, nextHealth, nextJobs]) => {
        if (cancelled) return;
        setLoadError(null);
        if (!settingsMutatedRef.current) {
          setSettings(nextSettings);
        }
        setHealth(nextHealth);
        if (!jobsMutatedRef.current) {
          setJobs(nextJobs.jobs);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : '加载配置失败');
      })
      .finally(() => {
        if (!cancelled) {
          setHealthLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    return subscribeToJobEvents(api.getEventsUrl(), (event) => {
      jobsMutatedRef.current = true;
      setJobs((prev) => applyJobEvent(prev, event));
    });
  }, [api]);

  const handleStartDownload = useCallback(
    async (selection: StartDownloadSelection) => {
      setStartingDownload(true);
      try {
        const created = await api.createJob({
          video: selection.video,
          qualityHeight: selection.qualityHeight,
          subtitleTrack: selection.subtitleTrack,
        });
        jobsMutatedRef.current = true;
        setJobs((prev) => (prev.some((job) => job.id === created.id) ? prev : [created, ...prev]));
      } finally {
        setStartingDownload(false);
      }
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
      jobsMutatedRef.current = true;
      setJobs((prev) => applyJobEvent(prev, { type: 'job_updated', job: updated }));
    },
    [api],
  );

  const handleRetryDownload = useCallback(
    async (jobId: string) => {
      const updated = await api.retryJobDownload(jobId);
      jobsMutatedRef.current = true;
      setJobs((prev) => applyJobEvent(prev, { type: 'job_updated', job: updated }));
    },
    [api],
  );

  const handleRetryTranslation = useCallback(
    async (jobId: string) => {
      const updated = await api.retryJobTranslation(jobId);
      jobsMutatedRef.current = true;
      setJobs((prev) => applyJobEvent(prev, { type: 'job_updated', job: updated }));
    },
    [api],
  );

  const handleDeleteJob = useCallback(
    async (jobId: string, options: { deleteFiles: boolean }) => {
      await api.deleteJob(jobId, options);
      jobsMutatedRef.current = true;
      setJobs((prev) => applyJobEvent(prev, { type: 'job_deleted', jobId }));
    },
    [api],
  );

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
            jobs={jobs}
            startingDownload={startingDownload}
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
            healthLoading={healthLoading}
            onRefreshHealth={refreshHealth}
            onSettingsSaved={(updated) => {
              settingsMutatedRef.current = true;
              setSettings(updated);
            }}
          />
        )}
      </main>
    </div>
  );
}
