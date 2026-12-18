import { useLayoutEffect, useRef } from 'react';

const EASE_OUT_FALLBACK = 'cubic-bezier(0.23, 1, 0.32, 1)';
const EASE_IN_OUT_FALLBACK = 'cubic-bezier(0.77, 0, 0.175, 1)';

const MOTION_DURATION = {
  status: 160,
  stage: 180,
  morph: 180,
  reinsert: 200,
  arrival: 220,
  shift: 240,
  reduced: 150,
  staggerStep: 40,
} as const;

function canAnimateElement(el: Element | null): el is Element {
  return el !== null && typeof el.animate === 'function' && 'matchMedia' in window;
}

function prefersReducedMotion(): boolean {
  return 'matchMedia' in window && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type MotionCurveToken = '--bireel-ease-out' | '--bireel-ease-in-out';

function readMotionCurve(token: MotionCurveToken, fallback: string): string {
  const root = document.documentElement;
  const value = root ? getComputedStyle(root).getPropertyValue(token).trim() : '';
  return value || fallback;
}

const presets = {
  status: { duration: MOTION_DURATION.status, fromOpacity: 0.35, fromY: 4 },
  stage: { duration: MOTION_DURATION.stage, fromOpacity: 0.5, fromY: 4 },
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
    if (!canAnimateElement(el)) return;
    running.current?.cancel();
    const reduce = prefersReducedMotion();
    const easing = readMotionCurve('--bireel-ease-out', EASE_OUT_FALLBACK);
    const anim = el.animate(
      reduce
        ? [{ opacity: options.fromOpacity }, { opacity: 1 }]
        : [
            { opacity: options.fromOpacity, translate: `0 ${options.fromY}px` },
            { opacity: 1, translate: '0 0' },
          ],
      { duration: reduce ? MOTION_DURATION.reduced : options.duration, easing },
    );
    running.current = anim;
    anim.onfinish = () => {
      if (running.current === anim) running.current = null;
    };
  }, [stateKey, options]);
  return ref;
}

const MAX_ANIMATED_ARRIVALS = 3;
const MAX_FLIP_SHIFT_PX = 160;
const VIEWPORT_BUFFER_PX = 160;

interface JobMotionItem {
  readonly id: string;
  readonly layoutKey: string;
}

function cancelAnimations(animations: Map<Element, Animation>) {
  for (const animation of animations.values()) animation.cancel();
  animations.clear();
}

export function useJobListMotion(items: readonly JobMotionItem[], ready: boolean) {
  const listRef = useRef<HTMLDivElement>(null);
  const previous = useRef<readonly JobMotionItem[] | null>(null);
  const seen = useRef<Set<string> | null>(null);
  const prevTops = useRef(new Map<string, number>());
  const prevLayouts = useRef(new Map<string, string>());
  const running = useRef(new Map<Element, Animation>());

  useLayoutEffect(() => {
    const animations = running.current;
    return () => cancelAnimations(animations);
  }, []);

  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = ready ? items : null;
    if (!ready) return;
    if (
      last?.length === items.length &&
      items.every(({ id, layoutKey }, index) => last[index]?.id === id && last[index]?.layoutKey === layoutKey)
    )
      return;
    const list = listRef.current;

    if (seen.current === null) {
      seen.current = new Set(items.map((item) => item.id));
      if (!list) return;
      const listTop = list.getBoundingClientRect().top;
      const nextTops = new Map<string, number>();
      const nextLayouts = new Map<string, string>();
      for (let i = 0; i < items.length; i++) {
        const el = list.children[i];
        const item = items[i];
        if (!el || !item) continue;
        nextTops.set(item.id, el.getBoundingClientRect().top - listTop);
        nextLayouts.set(item.id, item.layoutKey);
      }
      prevTops.current = nextTops;
      prevLayouts.current = nextLayouts;
      return;
    }

    if (!list) {
      cancelAnimations(running.current);
      prevTops.current = new Map();
      prevLayouts.current = new Map();
      return;
    }

    const canAnimate = canAnimateElement(list);
    const reduce = canAnimate && prefersReducedMotion();
    const easeOut = canAnimate ? readMotionCurve('--bireel-ease-out', EASE_OUT_FALLBACK) : EASE_OUT_FALLBACK;
    const easeInOut = canAnimate ? readMotionCurve('--bireel-ease-in-out', EASE_IN_OUT_FALLBACK) : EASE_IN_OUT_FALLBACK;

    const known = seen.current;
    const arrivedIds = new Set(items.filter((item) => !known.has(item.id)).map((item) => item.id));
    for (const id of arrivedIds) known.add(id);
    const animateArrivals = arrivedIds.size > 0 && arrivedIds.size <= MAX_ANIMATED_ARRIVALS;

    const entries: { el: Element; item: JobMotionItem }[] = [];
    for (let i = 0; i < items.length; i++) {
      const el = list.children[i];
      const item = items[i];
      if (el && item) entries.push({ el, item });
    }

    const listTop = list.getBoundingClientRect().top;
    const visualTops = new Map<Element, number>();
    for (const { el } of entries) {
      const prevAnim = running.current.get(el);
      if (prevAnim) {
        visualTops.set(el, el.getBoundingClientRect().top - listTop);
      }
    }

    cancelAnimations(running.current);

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
  }, [items, ready]);
  return listRef;
}
