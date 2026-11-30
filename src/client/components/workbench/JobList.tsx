import { ListVideo } from 'lucide-react';
import { useState } from 'react';
import { translationKeyCheck } from '../../../shared/jobLifecycle.js';
import type { Job, PublicSettings } from '../../../shared/types.js';
import { JobListItem } from './JobListItem.js';

export interface JobListProps {
  jobs: Job[];
  settings: PublicSettings | null;
  onNavigateSettings: () => void;
  onOpenJobFolder?: (jobId: string) => void | Promise<void>;
  onCancelJob?: (jobId: string) => void | Promise<void>;
  onRetryDownload?: (jobId: string) => void | Promise<void>;
  onRetryTranslation?: (jobId: string) => void | Promise<void>;
  onRequestDelete?: (job: Job) => void;
}

export function JobList({
  jobs,
  settings,
  onNavigateSettings,
  onOpenJobFolder,
  onCancelJob,
  onRetryDownload,
  onRetryTranslation,
  onRequestDelete,
}: JobListProps) {
  const [jobActionErrors, setJobActionErrors] = useState<Record<string, string>>({});
  const [busyJobActions, setBusyJobActions] = useState<Record<string, string>>({});

  const clearJobActionError = (jobId: string) => {
    setJobActionErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  };

  const runJobAction = async (
    jobId: string,
    actionKey: string,
    fallbackError: string,
    action: () => void | Promise<void>,
  ) => {
    clearJobActionError(jobId);
    setBusyJobActions((prev) => ({ ...prev, [jobId]: actionKey }));
    try {
      await action();
    } catch (err) {
      const message = err instanceof Error ? err.message : fallbackError;
      setJobActionErrors((prev) => ({ ...prev, [jobId]: message }));
    } finally {
      setBusyJobActions((prev) => {
        if (!(jobId in prev)) return prev;
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
    }
  };

  const handleRetryDownload = async (job: Job, retry: (jobId: string) => void | Promise<void>) => {
    const missingKey = translationKeyCheck(
      job.subtitleTrack,
      settings ? settings.deepseek.hasApiKey : true,
    );
    if (missingKey) {
      setJobActionErrors((prev) => ({ ...prev, [job.id]: missingKey.message }));
      return;
    }
    await runJobAction(job.id, 'retry-download', '重试下载失败', () => retry(job.id));
  };

  const handleRetryTranslation = async (
    job: Job,
    retry: (jobId: string) => void | Promise<void>,
  ) => {
    if (settings && !settings.deepseek.hasApiKey) {
      setJobActionErrors((prev) => ({
        ...prev,
        [job.id]:
          '尚未配置 DeepSeek API Key，无法重试翻译。请先前往「设置」页填写并保存 DeepSeek API Key。',
      }));
      return;
    }
    await runJobAction(job.id, 'retry-translation', '重试翻译失败', () => retry(job.id));
  };

  return (
    <section className="card" aria-label="任务列表">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <ListVideo size={17} />
            任务列表
          </h2>
          <p className="card-subtitle">
            下载队列与翻译队列独立串行执行（互不阻塞），进度与状态通过实时推送同步
          </p>
        </div>
        <span className="pill pill-neutral">共 {jobs.length} 条</span>
      </div>

      {jobs.length === 0 ? (
        <div className="job-empty-state">
          暂无下载任务。请在上方粘贴 YouTube 链接解析后点击「开始下载」。
        </div>
      ) : (
        <div className="job-list">
          {jobs.map((job) => (
            <JobListItem
              key={job.id}
              job={job}
              busyAction={busyJobActions[job.id]}
              actionError={jobActionErrors[job.id]}
              onNavigateSettings={onNavigateSettings}
              onCancel={
                onCancelJob &&
                (() => void runJobAction(job.id, 'cancel', '取消任务失败', () => onCancelJob(job.id)))
              }
              onRetryDownload={onRetryDownload && (() => void handleRetryDownload(job, onRetryDownload))}
              onRetryTranslation={
                onRetryTranslation && (() => void handleRetryTranslation(job, onRetryTranslation))
              }
              onOpenFolder={
                onOpenJobFolder &&
                (() =>
                  void runJobAction(job.id, 'open-folder', '打开所在文件夹失败', () =>
                    onOpenJobFolder(job.id),
                  ))
              }
              onDelete={
                onRequestDelete &&
                (() => {
                  clearJobActionError(job.id);
                  onRequestDelete(job);
                })
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
