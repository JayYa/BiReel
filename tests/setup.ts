import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

configure({ asyncUtilTimeout: 5000 });

if (typeof window !== 'undefined') {
  const { EventSource } = await import('eventsource');
  Object.defineProperty(globalThis, 'EventSource', {
    value: EventSource,
    configurable: true,
    writable: true,
  });
}
