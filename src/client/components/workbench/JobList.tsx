import { ListVideo } from 'lucide-react';
import { useState } from 'react';
import type { ErrorNotice } from '../../../shared/apiErrors.js';
import type { Job, PublicSettings } from '../../../shared/types.js';
import { errorNotice } from '../../api.js';
import { JobListItem } from './JobListItem.js';

export interface JobListProps {
  jobs: Job[];
  settings: PublicSettings | null;
  onNavigateSettings: () => void;
  onOpenVideoFolder?: (jobId: string) => void | Promise<void>;
  onCancelJob?: (jobId: string) => void | Promise<void>;
  onRetryDownload?: (jobId: string) => void | Promise<void>;
  onRetryTranslation?: (jobId: string) => void | Promise<void>;
  onRequestDelete?: (job: Job) => void;
}

export function JobList({
  jobs,
  settings,
  onNavigateSettings,
  onOpenVideoFolder,
  onCancelJob,
  onRetryDownload,
  onRetryTranslation,
  onRequestDelete,
}: JobListProps) {
  const [jobActionErrors, setJobActionErrors] = useState<Record<string, ErrorNotice>>({});

  const clearJobActionError = (jobId: string) => {
    setJobActionErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  };

  const runJobAction = async (jobId: string, fallbackError: string, action: () => void | Promise<void>) => {
    clearJobActionError(jobId);
    try {
      await action();
    } catch (err) {
      const notice = errorNotice(err, fallbackError);
      setJobActionErrors((prev) => ({ ...prev, [jobId]: notice }));
    }
  };

  const translationConfigured = settings?.deepseek.hasApiKey ?? true;

  return (
    <section aria-label="任务列表">
      <h2>
        <ListVideo aria-hidden="true" />
        任务列表
      </h2>
      <p>下载队列与翻译队列独立串行执行（互不阻塞），进度与状态通过实时推送同步</p>
      <span>共 {jobs.length} 条</span>

      {jobs.length === 0 ? (
        <p>暂无下载任务。请在上方粘贴 YouTube 链接解析后点击「开始下载」。</p>
      ) : (
        <div className="stack-tight job-list">
          {jobs.map((job) => (
            <JobListItem
              key={job.id}
              job={job}
              actionError={jobActionErrors[job.id]}
              onNavigateSettings={onNavigateSettings}
              onCancel={onCancelJob && (() => runJobAction(job.id, '取消任务失败', () => onCancelJob(job.id)))}
              onRetryDownload={
                onRetryDownload && (() => runJobAction(job.id, '重试下载失败', () => onRetryDownload(job.id)))
              }
              onRetryTranslation={
                onRetryTranslation && (() => runJobAction(job.id, '重试翻译失败', () => onRetryTranslation(job.id)))
              }
              translationConfigured={translationConfigured}
              onOpenFolder={
                onOpenVideoFolder && (() => runJobAction(job.id, '打开所在文件夹失败', () => onOpenVideoFolder(job.id)))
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
