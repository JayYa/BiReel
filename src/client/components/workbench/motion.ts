export const EASE_OUT_FALLBACK = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const EASE_IN_OUT_FALLBACK = 'cubic-bezier(0.77, 0, 0.175, 1)';

export const MOTION_DURATION = {
  status: 160,
  stage: 180,
  morph: 180,
  reinsert: 200,
  arrival: 220,
  shift: 240,
  reduced: 150,
  staggerStep: 40,
} as const;

export function canAnimateElement(el: Element | null): el is Element {
  return el !== null && typeof el.animate === 'function' && 'matchMedia' in window;
}

export function prefersReducedMotion(): boolean {
  return 'matchMedia' in window && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type MotionCurveToken = '--bireel-ease-out' | '--bireel-ease-in-out';

const cachedCurves = new Map<MotionCurveToken, string>();

export function readMotionCurve(token: MotionCurveToken, fallback: string): string {
  const cached = cachedCurves.get(token);
  if (cached !== undefined) return cached;
  const root = document.documentElement;
  const value = root ? getComputedStyle(root).getPropertyValue(token).trim() : '';
  const resolved = value || fallback;
  if (value) cachedCurves.set(token, resolved);
  return resolved;
}
