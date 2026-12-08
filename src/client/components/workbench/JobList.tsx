import { ListVideo } from 'lucide-react';
import type { Job } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { JobListItem } from './JobListItem.js';

export interface JobListProps {
  onRequestDelete: (job: Job) => void;
  onNavigateSettings: () => void;
}

export function JobList({ onRequestDelete, onNavigateSettings }: JobListProps) {
  const store = useAppStore();
  const { jobs, jobCommandErrors } = useAppStoreSnapshot();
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
              commands={store.offeredJobCommandsFor(job)}
              commandError={jobCommandErrors[job.id]}
              onNavigateSettings={onNavigateSettings}
              onRun={(command) => store.runJobCommand(job.id, command)}
              onDelete={() => {
                store.clearJobCommandError(job.id);
                onRequestDelete(job);
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
