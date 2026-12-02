import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import { afterEach } from 'vitest';

configure({ asyncUtilTimeout: 5000 });

if (typeof window !== 'undefined') {
  const { EventSource } = await import('eventsource');
  Object.defineProperty(globalThis, 'EventSource', {
    value: EventSource,
    configurable: true,
    writable: true,
  });

  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.head.append(
    Object.assign(document.createElement('style'), {
      textContent: '[popover] { display: block !important }',
    }),
  );

  const { toast } = await import('@ui-sdk/react/toast');
  afterEach(() => {
    toast.dismiss();
  });
}
