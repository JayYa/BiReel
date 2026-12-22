import { useLayoutEffect, useRef } from 'react';

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const EASE_IN_OUT = 'cubic-bezier(0.77, 0, 0.175, 1)';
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
    running.current?.cancel();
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

const cancelAll = (animations: Map<Element, Animation>) => {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
};

export function useJobListMotion(items: readonly JobMotionItem[], ready: boolean) {
  const listRef = useRef<HTMLDivElement>(null);
  const previousItems = useRef<readonly JobMotionItem[] | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const positions = useRef(new Map<string, { top: number; layoutKey: string }>());
  const running = useRef(new Map<Element, Animation>());

  useLayoutEffect(() => {
    const animations = running.current;
    return () => cancelAll(animations);
  }, []);

  useLayoutEffect(() => {
    const lastItems = previousItems.current;
    previousItems.current = ready ? items : null;
    if (
      !ready ||
      (lastItems?.length === items.length &&
        items.every((item, i) => lastItems[i]?.id === item.id && lastItems[i]?.layoutKey === item.layoutKey))
    ) {
      return;
    }
    const list = listRef.current;
    const initial = seen.current === null;
    seen.current ??= new Set(items.map(({ id }) => id));
    if (!list) {
      cancelAll(running.current);
      positions.current.clear();
      return;
    }

    const animate = !initial && canAnimate(list);
    const reduce = animate && prefersReduced();
    const easeOut = animate ? readCurve('--bireel-ease-out', EASE_OUT) : EASE_OUT;
    const easeInOut = animate ? readCurve('--bireel-ease-in-out', EASE_IN_OUT) : EASE_IN_OUT;
    const arrivedIds = new Set(items.filter((item) => !seen.current?.has(item.id)).map((item) => item.id));
    for (const id of arrivedIds) seen.current.add(id);

    const entries = items
      .map((item, i) => ({ el: list.children[i], item }))
      .filter((entry): entry is { el: Element; item: JobMotionItem } => entry.el !== undefined);
    const listTop = list.getBoundingClientRect().top;
    const visualTops = new Map<Element, number>();
    for (const { el } of entries) {
      if (running.current.has(el)) visualTops.set(el, el.getBoundingClientRect().top - listTop);
    }
    cancelAll(running.current);

    const viewportHeight = window.innerHeight || Number.POSITIVE_INFINITY;
    const inViewport = new Set<Element>();
    const oldPositions = positions.current;
    positions.current = new Map();
    for (const { el, item } of entries) {
      const rect = el.getBoundingClientRect();
      positions.current.set(item.id, { top: rect.top - listTop, layoutKey: item.layoutKey });
      if (rect.bottom >= -160 && rect.top <= viewportHeight + 160) inViewport.add(el);
    }
    if (!animate) return;

    const play = (el: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      const anim = el.animate(keyframes, options);
      running.current.set(el, anim);
      anim.onfinish = () => {
        if (running.current.get(el) === anim) running.current.delete(el);
      };
    };

    let arrivedIndex = 0;
    for (const { el, item } of entries) {
      if (typeof el.animate !== 'function' || !inViewport.has(el)) continue;
      if (arrivedIds.has(item.id)) {
        if (arrivedIds.size > 3) continue;
        const delay = arrivedIds.size > 1 ? arrivedIndex++ * 40 : 0;
        play(
          el,
          reduce
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, translate: '0 -12px', clipPath: 'inset(0 0 100% 0)' },
                { opacity: 1, translate: '0 0', clipPath: 'inset(0 0 0 0)' },
              ],
          { duration: reduce ? 150 : 220, delay, easing: easeOut, fill: delay > 0 ? 'backwards' : 'none' },
        );
        continue;
      }
      const prev = oldPositions.get(item.id);
      if (!prev) continue;
      const naturalTop = positions.current.get(item.id)?.top ?? 0;
      const visualTop = visualTops.get(el);
      const deltaY = prev.top - naturalTop + (visualTop !== undefined ? visualTop - naturalTop : 0);
      const layoutChanged = prev.layoutKey !== item.layoutKey;
      const hasShift = !reduce && Math.abs(deltaY) >= 1;
      if (hasShift && layoutChanged) {
        const far = Math.abs(deltaY) > 160;
        play(
          el,
          [
            { opacity: 0, translate: `0 ${far ? -8 : deltaY}px` },
            { opacity: 1, translate: '0 0' },
          ],
          { duration: far ? 200 : 240, easing: far ? easeOut : easeInOut },
        );
      } else if (hasShift) {
        play(el, [{ translate: `0 ${deltaY}px` }, { translate: '0 0' }], { duration: 240, easing: easeInOut });
      } else if (layoutChanged) {
        play(
          el,
          reduce
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, translate: '0 6px' },
                { opacity: 1, translate: '0 0' },
              ],
          { duration: reduce ? 150 : 180, easing: easeOut },
        );
      }
    }
  });

  return listRef;
}
