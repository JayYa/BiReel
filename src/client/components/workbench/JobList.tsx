import { Button } from '@ui-sdk/react/button';
import { isActiveJob } from '../../../shared/jobLifecycle.js';
import { locateJob } from './locateJob.js';
import { useState, useRef, useEffect } from 'react';
import type { Job } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ClearCompletedDialog } from './ClearCompletedDialog.js';
import { DeleteJobDialog } from './DeleteJobDialog.js';
import { JobListItem } from './JobListItem.js';
import { JOB_STATUS_LABEL, formatCount, projectJobItem } from './jobDisplay.js';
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
  const active = jobs.filter(isActiveJob);
  const failed = items.filter(({ view }) => view.layout !== 'preview' && view.tone === 'failed');
  const firstActive = active[0];
  const firstFailed = failed[0]?.job;
  const previous = useRef<Map<string, Job['status']> | null>(null);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!jobsLoaded) return;
    const before = previous.current;
    previous.current = new Map(jobs.map((job) => [job.id, job.status]));
    if (!before) return;
    const changes = jobs.filter((job) => !isActiveJob(job) && before.get(job.id) !== job.status);
    if (changes.length)
      setAnnouncement(
        changes.map((job) => (job.title || job.videoId) + '，' + JOB_STATUS_LABEL[job.status]).join('。'),
      );
  }, [jobs, jobsLoaded]);
  const completedCount = jobs.filter((job) => job.status === 'completed').length;
  const listRef = useJobListMotion(
    items.map(({ job, view }) => ({
      id: job.id,
      layoutKey:
        view.layout === 'detailed'
          ? [view.layoutKey, ...view.stages.map((stage) => Boolean(stage.detail))].join(':')
          : view.layoutKey,
    })),
    jobsLoaded,
  );

  return (
    <>
      <section aria-label="任务列表" className="jobs">
        <div className="visually-hidden" role="status" aria-atomic="true">
          {announcement}
        </div>
        <div className="jobs-head">
          <h2>任务</h2>
          {loaded && jobs.length > 0 && <span className="jobs-count">{formatCount(jobs.length)}</span>}
          {firstActive && (
            <Button data-variant="ghost" data-tone="active" onClick={() => locateJob(firstActive.id)}>
              进行中 {formatCount(active.length)}
            </Button>
          )}
          {firstFailed && (
            <Button data-variant="ghost" data-tone="failed" onClick={() => locateJob(firstFailed.id)}>
              失败 {formatCount(failed.length)}
            </Button>
          )}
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
              <p>
                {translationConfigured
                  ? '选择外语字幕后，会生成与视频同名的双语字幕。'
                  : '可以先下载视频或中文字幕。配置翻译后，选择外语字幕即可生成双语字幕。'}
              </p>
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
