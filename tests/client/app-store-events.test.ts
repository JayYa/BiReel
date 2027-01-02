import { expect, it } from 'vitest';
import { setup, resolveInitialLoad } from '../helpers/appStoreHarness.js';
import { makeJob } from '../helpers/fakeAppStoreApi.js';

it('keeps a live Job when an older initial snapshot arrives and closes the subscription on disposal', async () => {
  const { api, store } = setup();
  store.start();
  try {
    expect(api.events.isOpen()).toBe(true);
    const job = makeJob('live', 'downloading', 2);
    api.events.emit({ type: 'job_updated', job });
    resolveInitialLoad(api, { jobs: { jobs: [], revision: 1 } });
    await expect.poll(() => store.getSnapshot().settings).not.toBeNull();
    expect(store.getSnapshot().jobs).toEqual([job]);
  } finally {
    store.dispose();
  }
  expect(api.events.isOpen()).toBe(false);
});
