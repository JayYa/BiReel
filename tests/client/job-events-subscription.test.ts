import { afterEach, describe, expect, it } from 'vitest';
import { subscribeToJobEvents } from '../../src/client/sse.js';
import type { JobSseEvent } from '../../src/shared/types.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

describe('job events subscription', () => {
  let backend: TestAppHarness | null = null;
  let unsubscribe: (() => void) | null = null;

  afterEach(async () => {
    unsubscribe?.();
    unsubscribe = null;
    await backend?.cleanup();
    backend = null;
  });

  it('runs on a global EventSource like a browser does', () => {
    expect(typeof EventSource).toBe('function');
  });

  it('delivers the snapshot event from the server', async () => {
    const app = await createTestApp();
    backend = app;
    const firstEvent = new Promise<JobSseEvent>((resolve) => {
      unsubscribe = subscribeToJobEvents(`${app.baseUrl}/api/events`, resolve);
    });

    await expect(firstEvent).resolves.toEqual({ type: 'snapshot', jobs: [], revision: 0 });
  });
});
