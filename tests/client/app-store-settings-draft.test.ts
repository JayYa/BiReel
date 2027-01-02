import { describe, expect, it, vi } from 'vitest';
import { loadedStore, setup, resolveInitialLoad } from '../helpers/appStoreHarness.js';
import { makeSettings, makeEnvironmentCheck } from '../helpers/fakeAppStoreApi.js';

describe('AppStore Settings Draft', () => {
  it('publishes Saved Settings and the normalized Settings Draft together exactly once', async () => {
    const { api, store } = await loadedStore();
    store.settingsDraft.open();
    store.settingsDraft.setDefaultDownloadDir(' /saved ');
    const snapshots: ReturnType<typeof store.getSnapshot>[] = [];
    store.subscribe(() => snapshots.push(store.getSnapshot()));
    const saving = store.settingsDraft.save();
    const settings = makeSettings({ defaultDownloadDir: '/saved', translationConfigured: false });
    api.updateSettings.last().resolve(settings);
    expect(await saving).toEqual({ saved: true });
    expect(snapshots).toMatchObject([
      { settings, settingsDraft: { defaultDownloadDir: '/saved' }, translationConfigured: false },
    ]);
    store.dispose();
  });
  it('updates global Saved Settings after closing the saving session', async () => {
    const { api, store } = await loadedStore();
    store.settingsDraft.open();
    store.settingsDraft.setDefaultDownloadDir('/saved');
    const saving = store.settingsDraft.save();
    store.settingsDraft.close();
    const settings = makeSettings({ defaultDownloadDir: '/saved', translationConfigured: false });
    api.updateSettings.last().resolve(settings);
    expect(await saving).toEqual({ saved: false });
    expect(store.getSnapshot()).toMatchObject({ settings, translationConfigured: false });
    store.dispose();
  });
  it('keeps edits made while a save is in flight and reports saved: false', async () => {
    const { api, store } = await loadedStore({
      settings: makeSettings({
        defaultDownloadDir: '/initial',
        deepseek: { hasApiKey: false, apiKeyMasked: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
      }),
    });
    store.settingsDraft.open();
    expect(api.warmupFolderPicker.calls).toHaveLength(1);

    store.settingsDraft.setDefaultDownloadDir('/next');
    const saving = store.settingsDraft.save();
    store.settingsDraft.setModel('deepseek-reasoner');

    const updated = makeSettings({
      defaultDownloadDir: '/next',
      deepseek: { hasApiKey: false, apiKeyMasked: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
    });
    api.updateSettings.last().resolve(updated);
    const outcome = await saving;

    expect(outcome).toEqual({ saved: false });
    expect(store.getSnapshot().settings?.defaultDownloadDir).toBe('/next');
    expect(store.getSnapshot().settingsDraft.defaultDownloadDir).toBe('/next');
    expect(store.getSnapshot().settingsDraft.model).toBe('deepseek-reasoner');
    store.dispose();
  });

  it('returns detachedError when an in-flight save fails after closing the draft session', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ defaultDownloadDir: '/initial' }) });
    store.settingsDraft.open();
    store.settingsDraft.setDefaultDownloadDir('/broken');

    const saving = store.settingsDraft.save();
    store.settingsDraft.close();
    expect(store.getSnapshot().settingsDraft.defaultDownloadDir).toBe('/initial');

    store.settingsDraft.open();
    const secondSave = store.settingsDraft.save();

    api.updateSettings.calls[0]?.reject(new Error('磁盘不可写'));
    const outcome = await saving;

    expect(outcome).toEqual({ saved: false, detachedError: '磁盘不可写' });
    expect(store.getSnapshot().settingsDraft.saveError).toBeNull();

    store.dispose();
    api.updateSettings.calls[1]?.reject(new Error('已卸载'));
    expect(await secondSave).toEqual({ saved: false });
  });

  it.each([
    ['DeepSeek', 'completed'],
    ['Cookie Source', 'completed'],
    ['DeepSeek', 'pending'],
    ['Cookie Source', 'pending'],
  ])('invalidates only the affected check when Saved Settings refresh %s (%s)', async (group, status) => {
    const settings = makeSettings();
    const { api, store } = await loadedStore({ settings });
    store.settingsDraft.open();
    const deepSeek = {
      ok: true,
      message: 'connected',
      model: settings.deepseek.model,
      baseUrl: settings.deepseek.baseUrl,
      latencyMs: 1,
    } as const;
    const cookies = { ok: true, mode: 'none', message: 'accessible', latencyMs: 2 } as const;
    const checks = Promise.all([store.settingsDraft.testDeepSeek(), store.settingsDraft.testCookies()]);
    const finishChecks = async () => {
      api.testDeepSeek.last().resolve(deepSeek);
      api.testCookies.last().resolve(cookies);
      await checks;
    };
    if (status === 'completed') {
      await finishChecks();
      expect(store.getSnapshot().settingsDraft).toMatchObject({
        deepSeekTestResult: deepSeek,
        cookieTestResult: cookies,
      });
    }
    const loading = store.loadInitialData();
    const change =
      group === 'DeepSeek'
        ? { deepseek: { ...settings.deepseek, model: 'new-model' } }
        : { binaries: { ...settings.binaries, ytDlpPath: '/new/yt-dlp' } };
    resolveInitialLoad(api, { settings: makeSettings(change) });
    await loading;
    if (status === 'pending') await finishChecks();
    expect(store.getSnapshot().settingsDraft).toMatchObject({
      deepSeekTestResult: group === 'DeepSeek' ? null : deepSeek,
      cookieTestResult: group === 'Cookie Source' ? null : cookies,
    });
    store.dispose();
  });
  it('drops stale DeepSeek and Cookie Source test results after edits or session close', async () => {
    const { api, store } = await loadedStore();
    store.settingsDraft.open();

    const testingDeepSeek = store.settingsDraft.testDeepSeek();
    store.settingsDraft.setBaseUrl('https://proxy.example/v1');
    api.testDeepSeek.last().resolve({
      ok: true,
      message: 'ok',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com',
      latencyMs: 12,
    });
    await testingDeepSeek;
    expect(store.getSnapshot().settingsDraft.deepSeekTestResult).toBeNull();

    store.settingsDraft.setCookieMode('extension');
    const testingCookies = store.settingsDraft.testCookies();
    store.settingsDraft.close();
    api.testCookies.last().resolve({
      ok: true,
      mode: 'extension',
      message: '有效',
      latencyMs: 18,
    });
    await testingCookies;
    expect(store.getSnapshot().settingsDraft.cookieTestResult).toBeNull();
    expect(store.getSnapshot().settingsDraft.cookieMode).toBe('none');
    store.dispose();
  });

  it('shows and acknowledges cookie migration notice once when opening settings', async () => {
    const { api, store } = await loadedStore({
      settings: makeSettings({ cookieMigrationNotice: true }),
    });
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(0);

    store.settingsDraft.open();
    expect(store.getSnapshot().settingsDraft.showCookieMigrationNotice).toBe(true);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(1);

    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await vi.waitFor(() => {
      expect(store.getSnapshot().settings?.cookieMigrationNotice).toBe(false);
    });
    expect(store.getSnapshot().settingsDraft.showCookieMigrationNotice).toBe(true);
    store.dispose();
  });

  it('acknowledges the cookie migration notice when Settings opens before initial loading finishes', async () => {
    const { store, api } = setup();
    const loading = store.loadInitialData();
    store.settingsDraft.open();
    resolveInitialLoad(api, { settings: makeSettings({ cookieMigrationNotice: true }) });
    await loading;
    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await vi.waitFor(() => expect(store.getSnapshot().settings?.cookieMigrationNotice).toBe(false));
    store.dispose();
  });

  it('falls back to the default save error when saving Settings Draft fails with a blank message', async () => {
    const { api, store } = await loadedStore();
    store.settingsDraft.open();
    store.settingsDraft.setDefaultDownloadDir('/broken');
    const saving = store.settingsDraft.save();
    api.updateSettings.last().reject(new Error('   '));
    expect(await saving).toEqual({ saved: false });
    expect(store.getSnapshot().settingsDraft.saveError).toBe('保存设置失败');
    store.dispose();
  });
});
describe('AppStore Environment Check', () => {
  it('falls back to the default error when Environment Check rejects with a blank message', async () => {
    const { store, api } = await loadedStore();
    const recheck = store.recheckEnvironmentCheckUncached();
    api.fetchEnvironmentCheck.last().reject(new Error('  '));
    expect(await recheck).toBe('failed');
    expect(store.getSnapshot().environmentCheckError).toBe('环境体检请求失败');
    store.dispose();
  });

  it('ignores an older Environment Check failure after a successful recheck', async () => {
    const { store, api } = await loadedStore();
    const first = store.recheckEnvironmentCheckUncached();
    const older = api.fetchEnvironmentCheck.last();
    const second = store.recheckEnvironmentCheckUncached();
    const latest = makeEnvironmentCheck('2099.01.01');
    api.fetchEnvironmentCheck.last().resolve(latest);
    expect(await second).toBe('applied');
    older.reject(new Error('late failure'));
    expect(await first).toBe('superseded');
    expect(store.getSnapshot()).toMatchObject({ environmentCheck: latest, environmentCheckError: null });
    store.dispose();
  });
});
