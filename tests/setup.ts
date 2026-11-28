import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import { EventSource } from 'eventsource';

configure({ asyncUtilTimeout: 5000 });

if (typeof window !== 'undefined') {
  Object.defineProperty(globalThis, 'EventSource', {
    value: EventSource,
    configurable: true,
    writable: true,
  });
}
