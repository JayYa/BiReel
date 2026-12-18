import { Button } from '@ui-sdk/react/button';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { Job } from '../../../shared/types.js';
import { useAppStore, useAppStoreSnapshot } from '../../appStore/index.js';
import { ClearCompletedDialog } from './ClearCompletedDialog.js';
import { JobListItem } from './JobListItem.js';
import { formatCount, sortJobsForAttention } from './jobDisplay.js';
import {
  canAnimateElement,
  EASE_IN_OUT_FALLBACK,
  EASE_OUT_FALLBACK,
  MOTION_DURATION,
  prefersReducedMotion,
  readMotionCurve,
} from './motion.js';

const MAX_ANIMATED_ARRIVALS = 3;
const MAX_FLIP_SHIFT_PX = 160;
const VIEWPORT_BUFFER_PX = 160;

interface JobMotionItem {
  readonly id: string;
  readonly layoutKey: string;
}

function layoutKeyForJob(job: Job, hasCommandError: boolean): string {
  const errorSuffix = hasCommandError ? ':error' : '';
  if (job.status === 'completed') return `completed${errorSuffix}`;
  if (job.status === 'inspected' && job.sourceVideo) return `preview${errorSuffix}`;
  if (job.status === 'inspection_failed') return `inspecting:failed${errorSuffix}`;
  if (job.status === 'queued_inspection' || job.status === 'inspecting') {
    return `inspecting${errorSuffix}`;
  }
  if (job.status === 'download_failed' || job.status === 'translation_failed') {
    return `detailed:failed${errorSuffix}`;
  }
  return `detailed${errorSuffix}`;
}

function parseStructureSignature(signature: string): JobMotionItem[] {
  if (!signature) return [];
  return signature.split('\n').map((entry) => {
    const sep = entry.indexOf('\t');
    return { id: entry.slice(0, sep), layoutKey: entry.slice(sep + 1) };
  });
}

function useJobListMotion(listRef: RefObject<HTMLDivElement | null>, structureSignature: string, ready: boolean) {
  const seen = useRef<Set<string> | null>(null);
  const prevTops = useRef(new Map<string, number>());
  const prevLayouts = useRef(new Map<string, string>());
  const running = useRef(new WeakMap<Element, Animation>());

  useLayoutEffect(() => {
    if (!ready) return;
    const currentItems = parseStructureSignature(structureSignature);
    const list = listRef.current;

    if (seen.current === null) {
      seen.current = new Set(currentItems.map((item) => item.id));
      if (!list) return;
      const listTop = list.getBoundingClientRect().top;
      const nextTops = new Map<string, number>();
      const nextLayouts = new Map<string, string>();
      for (let i = 0; i < currentItems.length; i++) {
        const el = list.children[i];
        const item = currentItems[i];
        if (!el || !item) continue;
        nextTops.set(item.id, el.getBoundingClientRect().top - listTop);
        nextLayouts.set(item.id, item.layoutKey);
      }
      prevTops.current = nextTops;
      prevLayouts.current = nextLayouts;
      return;
    }

    if (!list) {
      prevTops.current = new Map();
      prevLayouts.current = new Map();
      return;
    }

    const canAnimate = canAnimateElement(list);
    const reduce = canAnimate && prefersReducedMotion();
    const easeOut = canAnimate ? readMotionCurve('--bireel-ease-out', EASE_OUT_FALLBACK) : EASE_OUT_FALLBACK;
    const easeInOut = canAnimate ? readMotionCurve('--bireel-ease-in-out', EASE_IN_OUT_FALLBACK) : EASE_IN_OUT_FALLBACK;

    const known = seen.current;
    const arrivedIds = new Set(currentItems.filter((item) => !known.has(item.id)).map((item) => item.id));
    for (const id of arrivedIds) known.add(id);
    const animateArrivals = arrivedIds.size > 0 && arrivedIds.size <= MAX_ANIMATED_ARRIVALS;

    const entries: { el: Element; item: JobMotionItem }[] = [];
    for (let i = 0; i < currentItems.length; i++) {
      const el = list.children[i];
      const item = currentItems[i];
      if (el && item) entries.push({ el, item });
    }

    const listTop = list.getBoundingClientRect().top;
    const visualTops = new Map<Element, number>();
    const activeAnims: { el: Element; anim: Animation }[] = [];
    for (const { el } of entries) {
      const prevAnim = running.current.get(el);
      if (prevAnim) {
        visualTops.set(el, el.getBoundingClientRect().top - listTop);
        activeAnims.push({ el, anim: prevAnim });
      }
    }

    for (const { el, anim } of activeAnims) {
      anim.cancel();
      running.current.delete(el);
    }

    const viewportHeight = window.innerHeight || Number.POSITIVE_INFINITY;
    const naturalTops = new Map<Element, number>();
    const inViewport = new Set<Element>();
    const nextTops = new Map<string, number>();
    const nextLayouts = new Map<string, string>();
    for (const { el, item } of entries) {
      const rect = el.getBoundingClientRect();
      const naturalTop = rect.top - listTop;
      naturalTops.set(el, naturalTop);
      if (rect.bottom >= -VIEWPORT_BUFFER_PX && rect.top <= viewportHeight + VIEWPORT_BUFFER_PX) {
        inViewport.add(el);
      }
      nextTops.set(item.id, naturalTop);
      nextLayouts.set(item.id, item.layoutKey);
    }

    const oldTops = prevTops.current;
    const oldLayouts = prevLayouts.current;
    prevTops.current = nextTops;
    prevLayouts.current = nextLayouts;

    if (!canAnimate) return;

    const track = (el: Element, anim: Animation) => {
      running.current.set(el, anim);
      anim.onfinish = () => {
        if (running.current.get(el) === anim) running.current.delete(el);
      };
    };

    let arrivedIndex = 0;
    for (const { el, item } of entries) {
      if (typeof el.animate !== 'function' || !inViewport.has(el)) continue;

      const isArrived = arrivedIds.has(item.id);
      if (isArrived) {
        if (!animateArrivals) continue;
        const delay = arrivedIds.size > 1 ? arrivedIndex * MOTION_DURATION.staggerStep : 0;
        arrivedIndex++;
        const anim = el.animate(
          reduce
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, translate: '0 -12px', clipPath: 'inset(0 0 100% 0)' },
                { opacity: 1, translate: '0 0', clipPath: 'inset(0 0 0 0)' },
              ],
          {
            duration: reduce ? MOTION_DURATION.reduced : MOTION_DURATION.arrival,
            delay,
            easing: easeOut,
            fill: delay > 0 ? 'backwards' : 'none',
          },
        );
        track(el, anim);
        continue;
      }

      const prevTop = oldTops.get(item.id);
      const prevLayout = oldLayouts.get(item.id);
      const naturalTop = naturalTops.get(el) ?? 0;
      const visualTop = visualTops.get(el);
      const residual = visualTop !== undefined ? visualTop - naturalTop : 0;
      const deltaY = prevTop !== undefined ? prevTop - naturalTop + residual : 0;
      const layoutChanged = prevLayout !== undefined && prevLayout !== item.layoutKey;
      const hasShift = !reduce && Math.abs(deltaY) >= 1;

      if (hasShift && layoutChanged) {
        if (Math.abs(deltaY) > MAX_FLIP_SHIFT_PX) {
          track(
            el,
            el.animate(
              [
                { opacity: 0, translate: '0 -8px' },
                { opacity: 1, translate: '0 0' },
              ],
              { duration: MOTION_DURATION.reinsert, easing: easeOut },
            ),
          );
        } else {
          track(
            el,
            el.animate(
              [
                { opacity: 0, translate: `0 ${deltaY}px` },
                { opacity: 1, translate: '0 0' },
              ],
              { duration: MOTION_DURATION.shift, easing: easeInOut },
            ),
          );
        }
      } else if (hasShift) {
        track(
          el,
          el.animate([{ translate: `0 ${deltaY}px` }, { translate: '0 0' }], {
            duration: MOTION_DURATION.shift,
            easing: easeInOut,
          }),
        );
      } else if (layoutChanged) {
        track(
          el,
          el.animate(
            reduce
              ? [{ opacity: 0 }, { opacity: 1 }]
              : [
                  { opacity: 0, translate: '0 6px' },
                  { opacity: 1, translate: '0 0' },
                ],
            { duration: reduce ? MOTION_DURATION.reduced : MOTION_DURATION.morph, easing: easeOut },
          ),
        );
      }
    }
  }, [structureSignature, ready, listRef]);
}

export interface JobListProps {
  setupNeeded: boolean;
  onRequestDelete: (job: Job) => void;
  onNavigateSettings: () => void;
}

export function JobList({ setupNeeded, onRequestDelete, onNavigateSettings }: JobListProps) {
  const store = useAppStore();
  const { jobs, jobsLoaded, jobCommandErrors, loadError, translationConfigured } = useAppStoreSnapshot();
  const loaded = jobsLoaded || loadError !== null;
  const [clearOpen, setClearOpen] = useState(false);
  const sorted = sortJobsForAttention(jobs);
  const completedCount = jobs.filter((job) => job.status === 'completed').length;
  const listRef = useRef<HTMLDivElement>(null);
  const structureSignature = sorted
    .map((job) => `${job.id}\t${layoutKeyForJob(job, jobCommandErrors[job.id] !== undefined)}`)
    .join('\n');
  useJobListMotion(listRef, structureSignature, jobsLoaded);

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
              translationConfigured={translationConfigured}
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
  );
}
