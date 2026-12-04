import { ListVideo } from 'lucide-react';
import type { Job } from '../../../shared/types.js';
import type { JobCommands } from '../../jobCommands.js';
import { JobListItem } from './JobListItem.js';

export interface JobListProps {
  jobs: Job[];
  jobCommands: JobCommands;
  onRequestDelete: (job: Job) => void;
  onNavigateSettings: () => void;
}

export function JobList({ jobs, jobCommands, onRequestDelete, onNavigateSettings }: JobListProps) {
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
              commands={jobCommands.offeredFor(job)}
              commandError={jobCommands.commandErrorFor(job.id)}
              onNavigateSettings={onNavigateSettings}
              onRun={(command) => jobCommands.run(job.id, command)}
              onDelete={() => {
                jobCommands.clearCommandError(job.id);
                onRequestDelete(job);
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
