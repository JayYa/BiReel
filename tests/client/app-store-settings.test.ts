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
  it('loads settings and Jobs despite a failed check and retries only that check', async () => {
    const { api, store } = setup();
    const loading = store.loadInitialData();
    const settings = makeSettings();
    api.fetchEnvironmentCheck.last().reject(new Error('体检失败'));
    api.fetchSettings.last().resolve(settings);
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await loading;
    expect(store.getSnapshot()).toMatchObject({
      settings,
      jobsLoaded: true,
      loadError: null,
      environmentCheckError: '体检失败',
    });

    const retry = store.retryEnvironmentCheck();
    expect(api.fetchEnvironmentCheck.last().args).toEqual([{ refresh: false }]);
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    await retry;
    expect(store.getSnapshot().environmentCheckError).toBeNull();
    expect(api.fetchSettings.calls).toHaveLength(1);
    expect(api.fetchJobs.calls).toHaveLength(1);
  });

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
    await saving;
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    api.fetchSettings.last().resolve(makeSettings({ defaultDownloadDir: '/stale' }));
    initialCheck.resolve(makeEnvironmentCheck());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await loading;

    expect(store.getSnapshot().settings).toEqual(saved);
  });

  it('keeps newer settings when an older overlapping initial load settles late', async () => {
    const { api, store } = setup();
    const first = store.loadInitialData();
    const firstSettings = api.fetchSettings.last();
    const firstCheck = api.fetchEnvironmentCheck.last();
    const firstJobs = api.fetchJobs.last();

    const second = store.loadInitialData();
    const newerSettings = makeSettings({ defaultDownloadDir: '/newer' });
    resolveInitialLoad(api, {
      settings: newerSettings,
      environmentCheck: makeEnvironmentCheck('2026.12.01'),
    });
    await second;

    firstSettings.resolve(makeSettings({ defaultDownloadDir: '/older' }));
    firstCheck.resolve(makeEnvironmentCheck('2025.01.01'));
    firstJobs.resolve({ jobs: [], revision: 0 });
    await first;

    expect(store.getSnapshot().settings).toEqual(newerSettings);
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
  });

  it('ignores a late failure from an older overlapping initial load after a newer load succeeded', async () => {
    const { api, store } = setup();
    const first = store.loadInitialData();
    const firstSettings = api.fetchSettings.last();
    const firstCheck = api.fetchEnvironmentCheck.last();
    const firstJobs = api.fetchJobs.last();

    const second = store.loadInitialData();
    resolveInitialLoad(api);
    await second;

    firstSettings.reject(new Error('旧请求超时'));
    firstCheck.resolve(makeEnvironmentCheck());
    firstJobs.resolve({ jobs: [], revision: 0 });
    await first;

    expect(store.getSnapshot().loadError).toBeNull();
  });

  it('keeps the error from a newer failed Environment Check when an older initial load succeeds late', async () => {
    const { api, store } = setup();
    const initial = store.loadInitialData();
    const initialSettings = api.fetchSettings.last();
    const initialCheck = api.fetchEnvironmentCheck.last();
    const initialJobs = api.fetchJobs.last();

    const recheck = store.recheckEnvironmentCheckUncached();
    api.fetchEnvironmentCheck.last().reject(new Error('体检失败'));
    await recheck;
    expect(store.getSnapshot().environmentCheckError).toBe('体检失败');

    initialSettings.resolve(makeSettings());
    initialCheck.resolve(makeEnvironmentCheck());
    initialJobs.resolve({ jobs: [], revision: 0 });
    await initial;

    expect(store.getSnapshot().environmentCheckError).toBe('体检失败');
  });

  it('clears an earlier load error when a retried initial load succeeds after a concurrent saveSettings refreshed Environment Check', async () => {
    const { api, store } = setup();
    const failed = store.loadInitialData();
    api.fetchSettings.last().reject(new Error('配置暂不可用'));
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await failed;
    expect(store.getSnapshot().loadError).toBe('配置暂不可用');

    const retry = store.loadInitialData();
    const retrySettings = api.fetchSettings.last();
    const retryCheck = api.fetchEnvironmentCheck.last();
    const retryJobs = api.fetchJobs.last();

    const saved = makeSettings({ defaultDownloadDir: '/saved' });
    const saving = store.saveSettings({ defaultDownloadDir: '/saved' });
    api.updateSettings.last().resolve(saved);
    await saving;
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck('2026.12.01'));

    retrySettings.resolve(makeSettings({ defaultDownloadDir: '/stale' }));
    retryCheck.resolve(makeEnvironmentCheck('2025.01.01'));
    retryJobs.resolve({ jobs: [], revision: 0 });
    await retry;

    expect(store.getSnapshot()).toMatchObject({ loadError: null, settings: saved });
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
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
    expect(await second).toBe('applied');
    older.reject(new Error('体检超时'));
    expect(await first).toBe('superseded');

    expect(store.getSnapshot()).toMatchObject({ loadError: null, environmentCheckError: null });
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
  });

  it('preserves the last result and unrelated load error across a failed uncached check and retry', async () => {
    const { api, store } = await loadedStore();
    const previous = store.getSnapshot().environmentCheck;
    const loading = store.loadInitialData();
    api.fetchSettings.last().reject(new Error('配置不可用'));
    await loading;
    const recheck = store.recheckEnvironmentCheckUncached();
    api.fetchEnvironmentCheck.last().reject(new Error('超时'));
    expect(await recheck).toBe('failed');
    expect(store.getSnapshot()).toMatchObject({ environmentCheck: previous, environmentCheckError: '超时' });
    const retry = store.retryEnvironmentCheck();
    expect(api.fetchEnvironmentCheck.last().args).toEqual([{ refresh: true }]);
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
    await retry;
    expect(store.getSnapshot()).toMatchObject({ environmentCheckError: null, loadError: '配置不可用' });
  });

  it('reports a failed recheck separately', async () => {
    const { api, store } = await loadedStore();
    const recheck = store.recheckEnvironmentCheckUncached();
    api.fetchEnvironmentCheck.last().reject(new Error('体检失败'));
    await recheck;

    expect(store.getSnapshot().environmentCheckError).toBe('体检失败');
  });
});

describe('appStore saveSettings', () => {
  it('resolves with saved settings immediately and starts refreshing the cached Environment Check', async () => {
    const { api, store } = await loadedStore();
    const saved = makeSettings({ translationConfigured: false });

    const saving = store.saveSettings({ deepseek: { clearApiKey: true } });
    api.updateSettings.last().resolve(saved);
    const settings = await saving;

    expect(settings).toEqual(saved);
    expect(store.getSnapshot()).toMatchObject({ settings: saved, translationConfigured: false });
    expect(api.updateSettings.last().args).toEqual([{ deepseek: { clearApiKey: true } }]);

    const refresh = api.fetchEnvironmentCheck.last();
    expect(refresh.args).toEqual([{ refresh: false }]);
    refresh.resolve(makeEnvironmentCheck('2026.12.01'));
    await snapshotMatching(store, (snapshot) => snapshot.environmentCheck?.ytDlp.version === '2026.12.01');
    expect(store.getSnapshot().environmentCheck?.ytDlp.version).toBe('2026.12.01');
  });

  it('still succeeds when the follow-up Environment Check fails, reporting that separately', async () => {
    const { api, store } = await loadedStore();
    const saved = makeSettings({ defaultDownloadDir: '/saved' });

    const saving = store.saveSettings({ defaultDownloadDir: '/saved' });
    api.updateSettings.last().resolve(saved);
    const settings = await saving;
    expect(settings).toEqual(saved);

    api.fetchEnvironmentCheck.last().reject(new Error('环境体检失败'));
    await snapshotMatching(store, (snapshot) => snapshot.environmentCheckError !== null);
    expect(store.getSnapshot()).toMatchObject({ settings: saved, environmentCheckError: '环境体检失败' });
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

  it('stops queued writes when the entire AppStore is disposed', async () => {
    const { api, store } = await loadedStore();
    const first = store.saveSettings({});
    const queued = store.saveSettings({ defaultDownloadDir: '/next' });
    store.dispose();
    api.updateSettings.last().resolve(makeSettings());
    await first;
    expect(api.updateSettings.calls).toHaveLength(1);
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('serializes saves and continues after a rejected write', async () => {
    const { api, store } = await loadedStore();
    const first = store.saveSettings({ defaultDownloadDir: '/first' });
    const second = store.saveSettings({ defaultDownloadDir: '/second' });
    expect(api.updateSettings.calls).toHaveLength(1);
    api.updateSettings.last().reject(new Error('offline'));
    await expect(first).rejects.toThrow('offline');
    expect(api.updateSettings.last().args).toEqual([{ defaultDownloadDir: '/second' }]);
    api.updateSettings.last().resolve(makeSettings({ defaultDownloadDir: '/second' }));
    await second;
    expect(store.getSnapshot().settings?.defaultDownloadDir).toBe('/second');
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
    await saving;
    api.fetchEnvironmentCheck.last().resolve(makeEnvironmentCheck());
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

  it('does not let an earlier acknowledgement overwrite settings from a newer initial load', async () => {
    const { api, store } = await loadedStore({
      settings: makeSettings({ defaultDownloadDir: '/initial', cookieMigrationNotice: true }),
    });

    const acknowledging = store.acknowledgeCookieMigrationNotice();
    const reload = store.loadInitialData();
    const reloaded = makeSettings({ defaultDownloadDir: '/reloaded', cookieMigrationNotice: false });
    resolveInitialLoad(api, { settings: reloaded });
    await reload;

    api.markCookieMigrationNoticeSeen
      .last()
      .resolve(makeSettings({ defaultDownloadDir: '/initial', cookieMigrationNotice: false }));
    await acknowledging;

    expect(store.getSnapshot().settings).toEqual(reloaded);
  });
});
