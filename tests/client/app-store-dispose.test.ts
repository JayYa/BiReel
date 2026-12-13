import { describe, expect, it } from 'vitest';
import { makeEnvironmentCheck, makeJob, makeSettings } from '../helpers/fakeAppStoreApi.js';
import { loadedStore, resolveInitialLoad, setup } from '../helpers/appStoreHarness.js';

describe('appStore dispose', () => {
  it('closes the Job event subscription and ignores responses that arrive afterwards', async () => {
    const { api, jobEvents, store } = setup();
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });
    store.start();
    const before = store.getSnapshot();
    const recheck = store.recheckEnvironmentCheckUncached();
    const running = store.runJobCommand('job-1', 'cancel');

    store.dispose();
    resolveInitialLoad(api, {
      settings: makeSettings(),
      jobs: { jobs: [makeJob('job-1', 'completed', 1)], revision: 1 },
    });
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    api.cancelJob.last().reject(new Error('late failure'));
    expect(await recheck).toBe('superseded');
    await running;
    jobEvents.emit({ type: 'job_updated', job: makeJob('job-2', 'queued_download', 1) });

    expect(jobEvents.isOpen()).toBe(false);
    expect(store.getSnapshot()).toBe(before);
    expect(notifications).toBe(0);
  });

  it('ignores a save and an acknowledgement that settle after dispose', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ cookieMigrationNotice: true }) });
    const before = store.getSnapshot();
    const saving = store.saveSettings({ defaultDownloadDir: '/late' });
    const acknowledging = store.acknowledgeCookieMigrationNotice();

    store.dispose();
    api.updateSettings.last().resolve(makeSettings({ defaultDownloadDir: '/late' }));
    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings());
    await saving;
    await acknowledging;

    expect(store.getSnapshot()).toBe(before);
    expect(api.fetchEnvironmentCheck.calls).toHaveLength(1);
  });
});
