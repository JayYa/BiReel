import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useJobListMotion } from '../../src/client/components/workbench/motion.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([0.3, 0.7])('continues from the visible row position at progress %s', (progress) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const createAnimation = (_frames: Keyframe[]) => ({
    cancel: vi.fn<() => void>(),
    effect: { getComputedTiming: () => ({ progress }) },
  });
  const animate = vi.fn<typeof createAnimation>(createAnimation);

  function List({ first }: { first?: string }) {
    const items = first ? [{ id: 'new', layoutKey: first }] : [];
    items.push({ id: 'existing', layoutKey: 'completed' });
    const ref = useJobListMotion(items, true);
    return (
      <div ref={ref}>
        {items.map(({ id, layoutKey }, index) => (
          <div
            key={id + layoutKey}
            ref={(el) => {
              if (!el) return;
              Object.defineProperties(el, {
                offsetTop: { value: index * 100, configurable: true },
                offsetHeight: { value: 100, configurable: true },
                animate: { value: animate, configurable: true },
              });
              if (el.parentElement)
                Object.defineProperty(el.parentElement, 'animate', { value: animate, configurable: true });
            }}
          />
        ))}
      </div>
    );
  }

  const { rerender } = render(<List />);
  expect(animate).not.toHaveBeenCalled();
  rerender(<List first="inspecting" />);
  expect(animate.mock.lastCall?.[0][0]).toEqual({ translate: '0 -100px' });
  rerender(<List first="preview" />);
  expect(animate.mock.lastCall?.[0][0]).not.toHaveProperty('opacity');
  expect(animate).toHaveBeenCalledTimes(3);
  rerender(<List />);
  expect(animate.mock.lastCall?.[0][0]).toEqual({ translate: `0 ${100 * progress}px` });
});
