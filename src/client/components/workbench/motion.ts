import { useLayoutEffect, useRef } from 'react';

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

const canAnimate = (el: Element | null): el is Element =>
  el !== null && typeof el.animate === 'function' && 'matchMedia' in window;
const prefersReduced = () => 'matchMedia' in window && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const readCurve = (token: string, fallback: string) =>
  (document.documentElement ? getComputedStyle(document.documentElement).getPropertyValue(token).trim() : '') ||
  fallback;

const presets = {
  status: { duration: 160, fromOpacity: 0.35, fromY: 4 },
  stage: { duration: 180, fromOpacity: 0.5, fromY: 4 },
};

export function useStateTransitionMotion<T extends HTMLElement>(stateKey: string, preset: keyof typeof presets) {
  const ref = useRef<T>(null);
  const options = presets[preset];
  const prevKey = useRef(stateKey);
  const running = useRef<Animation | null>(null);

  useLayoutEffect(() => () => running.current?.cancel(), []);
  useLayoutEffect(() => {
    if (prevKey.current === stateKey) return;
    prevKey.current = stateKey;
    const el = ref.current;
    if (!canAnimate(el)) return;
    if (running.current?.playState === 'running') return;
    const reduce = prefersReduced();
    const anim = el.animate(
      reduce
        ? [{ opacity: options.fromOpacity }, { opacity: 1 }]
        : [
            { opacity: options.fromOpacity, translate: `0 ${options.fromY}px` },
            { opacity: 1, translate: '0 0' },
          ],
      { duration: reduce ? 150 : options.duration, easing: readCurve('--bireel-ease-out', EASE_OUT) },
    );
    running.current = anim;
    anim.onfinish = () => {
      if (running.current === anim) running.current = null;
    };
  }, [stateKey, options]);
  return ref;
}

interface JobMotionItem {
  readonly id: string;
  readonly layoutKey: string;
}

interface RowPosition {
  el: HTMLElement;
  top: number;
  height: number;
  motion?: { animation: Animation; offset: number; clipped: number };
}

export function useJobListMotion(items: readonly JobMotionItem[], ready: boolean) {
  const listRef = useRef<HTMLDivElement>(null);
  const previousItems = useRef<readonly JobMotionItem[] | null>(null);
  const positions = useRef(new Map<string, RowPosition>());

  useLayoutEffect(() => {
    const rows = positions.current;
    return () => {
      for (const row of rows.values()) row.motion?.animation.cancel();
      rows.clear();
      previousItems.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const lastItems = previousItems.current;
    previousItems.current = ready ? items : null;
    if (
      lastItems?.length === items.length &&
      items.every((item, i) => lastItems[i]?.id === item.id && lastItems[i]?.layoutKey === item.layoutKey)
    )
      return;

    const list = listRef.current;
    const rows = positions.current;
    if (!ready || !list) {
      for (const row of rows.values()) row.motion?.animation.cancel();
      rows.clear();
      return;
    }

    const animate = lastItems !== null && canAnimate(list);
    const reduce = animate && prefersReduced();
    const easing = animate ? readCurve('--bireel-ease-out', EASE_OUT) : EASE_OUT;
    const listTop = list.getBoundingClientRect().top;
    const ids = new Set(items.map((item) => item.id));
    for (const [id, row] of rows) {
      if (ids.has(id)) continue;
      row.motion?.animation.cancel();
      rows.delete(id);
    }

    const entries = items.flatMap(({ id }, i) => {
      const el = list.children[i];
      if (!(el instanceof HTMLElement)) return [];
      return { id, el, top: el.offsetTop, height: el.offsetHeight };
    });
    const arrivals = entries.filter(({ id }) => !rows.has(id)).length;
    for (const { id, el, top, height } of entries) {
      const prev = rows.get(id);
      if (prev?.el === el && prev.top === top && prev.height === height) continue;
      const row: RowPosition = { el, top, height };
      rows.set(id, row);
      const motion = prev?.motion;
      const remaining = 1 - (motion?.animation.effect?.getComputedTiming().progress ?? 1);
      motion?.animation.cancel();
      if (!animate || top + height + listTop < -160 || top + listTop > window.innerHeight + 160) continue;
      if (!prev && arrivals > 3) continue;
      if (reduce) {
        if (!prev) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing });
        continue;
      }

      const offset = prev ? prev.top - top + (motion?.offset ?? 0) * remaining : 0;
      const visibleHeight = prev ? prev.height - (motion?.clipped ?? 0) * remaining : 0;
      const clipped = Math.max(0, height - visibleHeight);
      if (!offset && !clipped) continue;
      const mask = clipped ? { maskImage: 'linear-gradient(black, black)', maskRepeat: 'no-repeat' } : {};
      const animation = el.animate(
        [
          { translate: `0 ${offset}px`, ...mask, ...(clipped && { maskSize: `100% ${visibleHeight}px` }) },
          { translate: '0 0', ...mask, ...(clipped && { maskSize: `100% ${height}px` }) },
        ],
        { duration: 240, easing },
      );
      row.motion = { animation, offset, clipped };
      animation.onfinish = () => {
        delete row.motion;
      };
    }
  });

  return listRef;
}
