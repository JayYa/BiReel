import { describe, expect, it } from 'vitest';
import { FAKE_EVENTS_URL, makeEnvironmentCheck, makeJob, makeSettings } from '../helpers/fakeAppStoreApi.js';
import { loadedStore, resolveInitialLoad, setup, snapshotMatching } from '../helpers/appStoreHarness.js';

describe('appStore initial load', () => {
  it('start subscribes to Job events and publishes the loaded settings, Environment Check and Jobs', async () => {
    const { api, jobEvents, store } = setup();
    const settings = makeSettings();
    const environmentCheck = makeEnvironmentCheck();
    const job = makeJob('job-1', 'completed', 1);

    store.start();
    api.fetchSettings.last().resolve(settings);
    api.fetchEnvironmentCheck.last().resolve(environmentCheck);
    api.fetchJobs.last().resolve({ jobs: [job], revision: 1 });
    const loaded = await snapshotMatching(store, (snapshot) => snapshot.settings !== null);

    expect(jobEvents.subscribedUrls).toEqual([FAKE_EVENTS_URL]);
    expect(api.fetchEnvironmentCheck.calls[0]?.args).toEqual([{ refresh: false }]);
    expect(loaded).toMatchObject({ settings, environmentCheck, jobs: [job], loadError: null });
  });
});

describe('appStore initial load failures', () => {
  it('shows the load error and clears it once a retry succeeds', async () => {
    const { api, store } = setup();
    const failing = store.loadInitialData();
    api.fetchSettings.last().reject(new Error('本地服务未响应'));
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await failing;
    expect(store.getSnapshot()).toMatchObject({ loadError: '本地服务未响应', settings: null });

    const settings = makeSettings();
    const retry = store.loadInitialData();
    resolveInitialLoad(api, { settings });
    await retry;

    expect(store.getSnapshot()).toMatchObject({ loadError: null, settings });
  });

  it('keeps settings saved while the initial load was in flight', async () => {
    const { api, store } = setup();
    const loading = store.loadInitialData();
    const initialCheck = api.fetchEnvironmentCheck.last();
    const saved = makeSettings({ defaultDownloadDir: '/saved' });

    const saving = store.saveSettings({ defaultDownloadDir: '/saved' });
    api.updateSettings.last().resolve(saved);
    await snapshotMatching(store, (snapshot) => snapshot.settings === saved);
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    await saving;
    api.fetchSettings.last().resolve(makeSettings({ defaultDownloadDir: '/stale' }));
    initialCheck.resolve(makeEnvironmentCheck());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await loading;

    expect(store.getSnapshot().settings).toEqual(saved);
  });
});

describe('appStore Environment Check', () => {
  it('forces an uncached recheck and keeps the newer result when an older response arrives late', async () => {
    const { api, store } = await loadedStore();
    const cachedRefresh = store.loadInitialData();
    const slowCheck = api.fetchEnvironmentCheck.last();
    const recheck = store.recheckEnvironmentCheckUncached();
    const fastCheck = api.fetchEnvironmentCheck.last();

    fastCheck.resolve(makeEnvironmentCheck('2026.12.01'));
    await recheck;
    slowCheck.resolve(makeEnvironmentCheck('2025.01.01'));
    api.fetchSettings.last().resolve(makeSettings());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await cachedRefresh;

    expect(fastCheck.args).toEqual([{ refresh: true }]);
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
  });

  it('ignores a late failure of an older Environment Check request', async () => {
    const { api, store } = await loadedStore();
    const first = store.recheckEnvironmentCheckUncached();
    const older = api.fetchEnvironmentCheck.last();
    const second = store.recheckEnvironmentCheckUncached();

    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck('2026.12.01'));
    await second;
    older.reject(new Error('体检超时'));
    await first;

    expect(store.getSnapshot()).toMatchObject({ loadError: null });
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
  });

  it('reports a failed recheck as the load error', async () => {
    const { api, store } = await loadedStore();
    const recheck = store.recheckEnvironmentCheckUncached();
    api.fetchEnvironmentCheck.last().reject(new Error('体检失败'));
    await recheck;

    expect(store.getSnapshot().loadError).toBe('体检失败');
  });
});

describe('appStore saveSettings', () => {
  it('publishes the saved settings, then refreshes the cached Environment Check', async () => {
    const { api, store } = await loadedStore();
    const saved = makeSettings({ translationConfigured: false });

    const saving = store.saveSettings({ deepseek: { clearApiKey: true } });
    api.updateSettings.last().resolve(saved);
    await snapshotMatching(store, (snapshot) => snapshot.settings === saved);
    expect(store.getSnapshot()).toMatchObject({ settings: saved, translationConfigured: false });
    const refresh = api.fetchEnvironmentCheck.last();
    refresh.resolve(makeEnvironmentCheck('2026.12.01'));

    await expect(saving).resolves.toEqual(saved);
    expect(api.updateSettings.last().args).toEqual([{ deepseek: { clearApiKey: true } }]);
    expect(refresh.args).toEqual([{ refresh: false }]);
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
  });

  it('still succeeds when the follow-up Environment Check fails, reporting that as the load error', async () => {
    const { api, store } = await loadedStore();
    const saved = makeSettings({ defaultDownloadDir: '/saved' });

    const saving = store.saveSettings({ defaultDownloadDir: '/saved' });
    api.updateSettings.last().resolve(saved);
    await snapshotMatching(store, (snapshot) => snapshot.settings === saved);
    api.fetchEnvironmentCheck.last().reject(new Error('环境体检失败'));

    await expect(saving).resolves.toEqual(saved);
    expect(store.getSnapshot()).toMatchObject({ settings: saved, loadError: '环境体检失败' });
  });

  it('rejects and leaves settings untouched when the server refuses the patch', async () => {
    const settings = makeSettings();
    const { api, store } = await loadedStore({ settings });

    const saving = store.saveSettings({ defaultDownloadDir: '' });
    api.updateSettings.last().reject(new Error('下载目录不能为空'));

    await expect(saving).rejects.toThrow('下载目录不能为空');
    expect(store.getSnapshot().settings).toEqual(settings);
    expect(api.fetchEnvironmentCheck.calls).toHaveLength(1);
  });
});

describe('appStore Cookie Source migration notice', () => {
  it('publishes the acknowledged settings so the notice is not offered again', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ cookieMigrationNotice: true }) });

    const acknowledging = store.acknowledgeCookieMigrationNotice();
    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await acknowledging;

    expect(store.getSnapshot().settings?.cookieMigrationNotice).toBe(false);
  });

  it('does not roll back settings saved while the acknowledgement was in flight', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ cookieMigrationNotice: true }) });
    const saved = makeSettings({ defaultDownloadDir: '/saved', cookieMigrationNotice: false });

    const acknowledging = store.acknowledgeCookieMigrationNotice();
    const saving = store.saveSettings({ defaultDownloadDir: '/saved' });
    api.updateSettings.last().resolve(saved);
    await snapshotMatching(store, (snapshot) => snapshot.settings === saved);
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    await saving;
    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await acknowledging;

    expect(store.getSnapshot().settings).toEqual(saved);
  });

  it('keeps the acknowledgement when a slower initial load returns the old notice flag', async () => {
    const { api, store } = setup();
    const loading = store.loadInitialData();

    const acknowledging = store.acknowledgeCookieMigrationNotice();
    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await acknowledging;
    resolveInitialLoad(api, { settings: makeSettings({ cookieMigrationNotice: true }) });
    await loading;

    expect(store.getSnapshot().settings?.cookieMigrationNotice).toBe(false);
  });

  it('resolves quietly and keeps the notice when the acknowledgement fails', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ cookieMigrationNotice: true }) });

    const acknowledging = store.acknowledgeCookieMigrationNotice();
    api.markCookieMigrationNoticeSeen.last().reject(new Error('网络错误'));

    await expect(acknowledging).resolves.toBeUndefined();
    expect(store.getSnapshot()).toMatchObject({ loadError: null, settings: { cookieMigrationNotice: true } });
  });
});
