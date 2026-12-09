import { Button } from '@ui-sdk/react/button';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { Job } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ClearCompletedDialog } from './ClearCompletedDialog.js';
import { JobListItem } from './JobListItem.js';
import { formatCount, sortJobsForAttention } from './jobDisplay.js';

const MAX_ANIMATED_ARRIVALS = 3;

function useArrivalAnimation(listRef: RefObject<HTMLDivElement | null>, ids: readonly string[], ready: boolean) {
  const seen = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    if (!ready) return;
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const known = seen.current;
    const arrived = ids.filter((id) => !known.has(id));
    for (const id of arrived) known.add(id);
    const list = listRef.current;
    if (!list || arrived.length === 0 || arrived.length > MAX_ANIMATED_ARRIVALS) return;
    if (!('animate' in list) || !('matchMedia' in window)) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const easing = getComputedStyle(list).getPropertyValue('--bireel-ease-out').trim() || 'ease-out';
    for (const id of arrived) {
      list.children[ids.indexOf(id)]?.animate(
        reduce
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, translate: '0 -4px' },
              { opacity: 1, translate: '0 0' },
            ],
        { duration: 200, easing },
      );
    }
  }, [ids, ready, listRef]);
}

export interface JobListProps {
  setupNeeded: boolean;
  onRequestDelete: (job: Job) => void;
  onNavigateSettings: () => void;
}

export function JobList({ setupNeeded, onRequestDelete, onNavigateSettings }: JobListProps) {
  const store = useAppStore();
  const { jobs, jobCommandErrors, settings, loadError } = useAppStoreSnapshot();
  const loaded = settings !== null || loadError !== null;
  const [clearOpen, setClearOpen] = useState(false);
  const sorted = sortJobsForAttention(jobs);
  const completed = jobs.filter((job) => job.status === 'completed');
  const listRef = useRef<HTMLDivElement>(null);
  useArrivalAnimation(
    listRef,
    sorted.map((job) => job.id),
    settings !== null,
  );

  return (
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
          {sorted.map((job) => (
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

      {loaded && completed.length >= 2 && (
        <div className="jobs-foot">
          <Button data-variant="ghost" onClick={() => setClearOpen(true)}>
            清除已完成（{formatCount(completed.length)}）
          </Button>
        </div>
      )}

      <ClearCompletedDialog
        open={clearOpen}
        count={completed.length}
        onClose={() => setClearOpen(false)}
        onConfirm={async () => {
          for (const job of completed) {
            await store.deleteJob(job.id, { deleteFiles: false });
          }
        }}
      />
    </section>
  );
}
