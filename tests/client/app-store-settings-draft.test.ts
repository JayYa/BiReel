import { describe, expect, it, vi } from 'vitest';
import { loadedStore } from '../helpers/appStoreHarness.js';
import { makeSettings } from '../helpers/fakeAppStoreApi.js';

describe('AppStore Settings Draft', () => {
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
});
