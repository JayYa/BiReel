import { Button } from '@ui-sdk/react/button';
import { useState } from 'react';
import type { Job } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ClearCompletedDialog } from './ClearCompletedDialog.js';
import { DeleteJobDialog } from './DeleteJobDialog.js';
import { JobListItem } from './JobListItem.js';
import { formatCount, projectJobItem } from './jobDisplay.js';
import { useJobListMotion } from './motion.js';

export interface JobListProps {
  setupNeeded: boolean;
  onNavigateSettings: () => void;
}

export function JobList({ setupNeeded, onNavigateSettings }: JobListProps) {
  const store = useAppStore();
  const { jobs, jobsLoaded, jobCommandErrors, loadError, translationConfigured } = useAppStoreSnapshot();
  const loaded = jobsLoaded || loadError !== null;
  const [clearOpen, setClearOpen] = useState(false);
  const [deleteTargetJob, setDeleteTargetJob] = useState<Job | null>(null);
  const handleConfirmDelete = async (options: { deleteFiles: boolean }) => {
    if (!deleteTargetJob) {
      return;
    }
    await store.deleteJob(deleteTargetJob.id, options);
  };
  const items = jobs.map((job) => ({
    job,
    view: projectJobItem(job, translationConfigured, jobCommandErrors[job.id]),
  }));
  const completedCount = jobs.filter((job) => job.status === 'completed').length;
  const listRef = useJobListMotion(
    items.map(({ job, view }) => ({ id: job.id, layoutKey: view.layoutKey })),
    jobsLoaded,
  );

  return (
    <>
      <section aria-label="任务列表" className="jobs">
        <div className="jobs-head">
          <h2>任务</h2>
          {loaded && jobs.length > 0 && <span className="jobs-count">{formatCount(jobs.length)}</span>}
        </div>

        {!loaded ? (
          <div className="jobs-empty">
            <p className="muted">正在读取任务…</p>
          </div>
        ) : jobs.length === 0 ? (
          setupNeeded ? (
            <div className="jobs-empty">
              <p>还没有任务。下载前需要先按上方提示完成设置。</p>
            </div>
          ) : (
            <div className="jobs-empty">
              <p>还没有任务。在上方粘贴一个 YouTube 链接开始。</p>
              <p>完成后，视频和同名的双语字幕放在同一个文件夹里，本地播放器打开视频会自动加载字幕。</p>
            </div>
          )
        ) : (
          <div className="job-list" ref={listRef}>
            {items.map(({ job, view }) => (
              <JobListItem
                key={job.id}
                jobId={job.id}
                view={view}
                onNavigateSettings={onNavigateSettings}
                onDelete={() => {
                  store.clearJobCommandError(job.id);
                  setDeleteTargetJob(job);
                }}
              />
            ))}
          </div>
        )}

        {loaded && completedCount >= 2 && (
          <div className="jobs-foot">
            <Button data-variant="ghost" onClick={() => setClearOpen(true)}>
              清除已完成（{formatCount(completedCount)}）
            </Button>
          </div>
        )}

        <ClearCompletedDialog
          open={clearOpen}
          count={completedCount}
          onClose={() => setClearOpen(false)}
          onConfirm={() => store.clearCompletedJobs()}
        />
      </section>
      <DeleteJobDialog job={deleteTargetJob} onClose={() => setDeleteTargetJob(null)} onConfirm={handleConfirmDelete} />
    </>
  );
}
