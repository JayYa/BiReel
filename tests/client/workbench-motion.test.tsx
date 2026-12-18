import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useJobListMotion, useStateTransitionMotion } from '../../src/client/components/workbench/motion.js';

const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
const cancellations: Array<ReturnType<typeof vi.fn<() => void>>> = [];
const animate = vi.fn<(frames: Keyframe[], options: KeyframeAnimationOptions) => Pick<Animation, 'cancel'>>(() => {
  const cancel = vi.fn<() => void>();
  cancellations.push(cancel);
  return { cancel };
});

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  animate.mockClear();
  cancellations.length = 0;
  if (originalAnimate) Object.defineProperty(Element.prototype, 'animate', originalAnimate);
  else Reflect.deleteProperty(Element.prototype, 'animate');
});

function Label({ state, preset }: { state: string; preset: 'status' | 'stage' }) {
  const ref = useStateTransitionMotion<HTMLSpanElement>(state, preset);
  return <span ref={ref}>{state}</span>;
}

it.each([
  ['status', 160, 0.35],
  ['stage', 180, 0.5],
] as const)('%s animates only on a state change and stops on unmount', (preset, duration, opacity) => {
  const view = render(<Label state="queued" preset={preset} />);
  expect(animate).not.toHaveBeenCalled();
  view.rerender(<Label state="active" preset={preset} />);
  expect(animate).toHaveBeenCalledWith(
    [
      { opacity, translate: '0 4px' },
      { opacity: 1, translate: '0 0' },
    ],
    expect.objectContaining({ duration }),
  );
  view.rerender(<Label state="active" preset={preset} />);
  expect(animate).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(cancellations[0]).toHaveBeenCalledOnce();
});

function List({ ids, ready = true, layout = 'compact' }: { ids: string[]; ready?: boolean; layout?: string }) {
  const ref = useJobListMotion(
    ids.map((id) => ({ id, layoutKey: layout })),
    ready,
  );
  return ids.length ? (
    <div ref={ref}>
      {ids.map((id) => (
        <div key={id}>{id}</div>
      ))}
    </div>
  ) : null;
}

it('skips initial Jobs, staggers up to three arrivals and cancels them on unmount', () => {
  const view = render(<List ids={[]} ready={false} />);
  view.rerender(<List ids={['a']} />);
  expect(animate).not.toHaveBeenCalled();
  view.rerender(<List ids={['a', 'b', 'c', 'd']} />);
  expect(animate.mock.calls.map(([, options]) => options.delay)).toEqual([0, 40, 80]);
  view.unmount();
  for (const cancel of cancellations) expect(cancel).toHaveBeenCalledOnce();
});

it('skips batches of four new Jobs and arrivals outside the viewport buffer', () => {
  const view = render(<List ids={[]} />);
  view.rerender(<List ids={['a', 'b', 'c', 'd']} />);
  expect(animate).not.toHaveBeenCalled();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, window.innerHeight + 161, 100, 40),
  );
  view.rerender(<List ids={['a', 'b', 'c', 'd', 'e']} />);
  expect(animate).not.toHaveBeenCalled();
});

function mockJobTop(readTop: () => number) {
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, this.children.length ? 0 : readTop(), 100, 40);
  });
}

it('continues an interrupted shift from the visible position and skips progress-only renders', () => {
  let top = 0;
  const measure = mockJobTop(() => top);
  const view = render(<List ids={['a']} />);
  measure.mockClear();
  view.rerender(<List ids={['a']} />);
  expect(measure).not.toHaveBeenCalled();
  top = 80;
  view.rerender(<List ids={['b', 'a']} />);
  expect(animate.mock.calls[1]?.[0][0]).toEqual({ translate: '0 -80px' });
  top = -30;
  cancellations[1]?.mockImplementation(() => {
    top = 0;
  });
  view.rerender(<List ids={['a']} />);
  expect(animate.mock.calls[2]?.[0][0]).toEqual({ translate: '0 50px' });
});

it.each([
  [0, 180, '0 6px'],
  [160, 240, '0 -160px'],
  [161, 200, '0 -8px'],
] as const)('a layout change with a %ipx shift uses the matching transition', (shift, duration, translate) => {
  let top = 0;
  mockJobTop(() => top);
  const view = render(<List ids={['a']} />);
  top = shift;
  view.rerender(<List ids={['a']} layout="detailed" />);
  expect(animate).toHaveBeenCalledWith(
    [
      { opacity: 0, translate },
      { opacity: 1, translate: '0 0' },
    ],
    expect.objectContaining({ duration }),
  );
});

it('reduced motion fades arrivals, layout changes and Stage changes without translation', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const view = render(<List ids={['a']} />);
  view.rerender(<List ids={['a', 'b']} layout="detailed" />);
  const stage = render(<Label state="queued" preset="stage" />);
  stage.rerender(<Label state="active" preset="stage" />);
  expect(animate.mock.calls.map(([frames, options]) => [frames, options.duration])).toEqual([
    [[{ opacity: 0 }, { opacity: 1 }], 150],
    [[{ opacity: 0 }, { opacity: 1 }], 150],
    [[{ opacity: 0.5 }, { opacity: 1 }], 150],
  ]);
});

it('reads the current easing when an active status transition is replaced', () => {
  const root = document.documentElement;
  try {
    root.style.setProperty('--bireel-ease-out', 'linear');
    const view = render(<Label state="queued" preset="status" />);
    view.rerender(<Label state="active" preset="status" />);
    root.style.setProperty('--bireel-ease-out', 'ease');
    view.rerender(<Label state="completed" preset="status" />);
    expect(cancellations[0]).toHaveBeenCalledOnce();
    expect(animate.mock.calls.map(([, options]) => options.easing)).toEqual(['linear', 'ease']);
  } finally {
    root.style.removeProperty('--bireel-ease-out');
  }
});

it('skips arrivals above the viewport buffer', () => {
  mockJobTop(() => -201);
  const view = render(<List ids={[]} />);
  view.rerender(<List ids={['a']} />);
  expect(animate).not.toHaveBeenCalled();
});

it('reduced motion skips pure shifts and fades status changes', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  let top = 80;
  mockJobTop(() => top);
  const view = render(<List ids={['a', 'b']} />);
  top = 0;
  view.rerender(<List ids={['b']} />);
  expect(animate).not.toHaveBeenCalled();
  const status = render(<Label state="queued" preset="status" />);
  status.rerender(<Label state="active" preset="status" />);
  expect(animate).toHaveBeenCalledWith([{ opacity: 0.35 }, { opacity: 1 }], expect.objectContaining({ duration: 150 }));
});
