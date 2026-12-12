import { describe, expect, it } from 'vitest';
import { createSettingsDraft } from '../../src/client/settingsDraft/index.js';
import { loadedStore, resolveInitialLoad, setup, snapshotMatching } from '../helpers/appStoreHarness.js';
import { makeSettings } from '../helpers/fakeAppStoreApi.js';
import { loadedDraft, persistedSettings } from '../helpers/settingsDraftHarness.js';

describe('Settings Draft DeepSeek', () => {
  it('clears the saved key on request and stops clearing it once a new key is typed', async () => {
    const { draft } = await loadedDraft();
    draft.setApiKeyInput('sk-typed');
    draft.markSavedApiKeyForRemoval();
    expect(draft.getSnapshot()).toMatchObject({ apiKeyInput: '', clearSavedApiKey: true });

    draft.setApiKeyInput('   ');
    expect(draft.getSnapshot().clearSavedApiKey).toBe(true);
    draft.setApiKeyInput('sk-new');
    expect(draft.getSnapshot()).toMatchObject({ apiKeyInput: 'sk-new', clearSavedApiKey: false });
  });

  it('tests connectivity with the unsaved DeepSeek draft and shows the result', async () => {
    const { api, draft } = await loadedDraft();
    draft.markSavedApiKeyForRemoval();
    draft.setBaseUrl('https://draft.test');
    draft.setModel('draft-model');

    const testing = draft.testDeepSeek();
    expect(api.testDeepSeek.last().args).toEqual([
      { apiKey: '', baseUrl: 'https://draft.test', model: 'draft-model', clearApiKey: true },
    ]);
    const response = {
      ok: true,
      message: '连通正常',
      model: 'draft-model',
      baseUrl: 'https://draft.test',
      latencyMs: 42,
    };
    api.testDeepSeek.last().resolve(response);
    await testing;
    expect(draft.getSnapshot().deepSeekTestResult).toEqual(response);
  });

  it('turns a rejected test into a failure result for the tested draft', async () => {
    const { api, draft } = await loadedDraft();
    const testing = draft.testDeepSeek();
    api.testDeepSeek.last().reject(new Error('网络错误'));
    await testing;
    expect(draft.getSnapshot().deepSeekTestResult).toEqual({
      ok: false,
      message: '网络错误',
      model: 'persisted-model',
      baseUrl: 'https://persisted.test',
      latencyMs: 0,
    });

    const unknown = draft.testDeepSeek();
    api.testDeepSeek.last().reject('boom');
    await unknown;
    expect(draft.getSnapshot().deepSeekTestResult).toMatchObject({ ok: false, message: '连通性测试失败' });
  });

  it('clears a stale result when any DeepSeek field changes', async () => {
    const { api, draft } = await loadedDraft();
    const edits = [
      () => draft.setApiKeyInput('sk-x'),
      () => draft.markSavedApiKeyForRemoval(),
      () => draft.setBaseUrl('https://other.test'),
      () => draft.setModel('other-model'),
    ];
    for (const editField of edits) {
      const testing = draft.testDeepSeek();
      api.testDeepSeek.last().reject(new Error('fail'));
      await testing;
      expect(draft.getSnapshot().deepSeekTestResult).not.toBeNull();
      editField();
      expect(draft.getSnapshot().deepSeekTestResult).toBeNull();
    }
  });

  it('drops test responses that return after a DeepSeek edit, a newer test, or disposal', async () => {
    const { api, draft } = await loadedDraft();
    const overtakenByEdit = draft.testDeepSeek();
    draft.setModel('edited');
    api.testDeepSeek.last().reject(new Error('late'));
    await overtakenByEdit;
    expect(draft.getSnapshot().deepSeekTestResult).toBeNull();

    const older = draft.testDeepSeek();
    const olderCall = api.testDeepSeek.last();
    const newer = draft.testDeepSeek();
    api.testDeepSeek.last().reject(new Error('newer'));
    await newer;
    olderCall.reject(new Error('older'));
    await older;
    expect(draft.getSnapshot().deepSeekTestResult).toMatchObject({ message: 'newer' });

    const afterDispose = draft.testDeepSeek();
    draft.dispose();
    api.testDeepSeek.last().reject(new Error('after dispose'));
    await afterDispose;
    expect(draft.getSnapshot().deepSeekTestResult).toBeNull();
  });

  it('clears a pre-hydration test result and drops an in-flight test when initial hydration changes DeepSeek fields', async () => {
    const completedBeforeHydration = setup();
    const firstDraft = createSettingsDraft({
      appStore: completedBeforeHydration.store,
      api: completedBeforeHydration.api.client,
    });
    const firstLoad = completedBeforeHydration.store.loadInitialData();
    const firstTest = firstDraft.testDeepSeek();
    completedBeforeHydration.api.testDeepSeek
      .last()
      .resolve({ ok: true, message: 'ok', model: '', baseUrl: '', latencyMs: 1 });
    await firstTest;
    expect(firstDraft.getSnapshot().deepSeekTestResult).not.toBeNull();
    resolveInitialLoad(completedBeforeHydration.api, { settings: persistedSettings });
    await firstLoad;
    expect(firstDraft.getSnapshot().deepSeekTestResult).toBeNull();

    const inFlightAcrossHydration = setup();
    const secondDraft = createSettingsDraft({
      appStore: inFlightAcrossHydration.store,
      api: inFlightAcrossHydration.api.client,
    });
    const secondLoad = inFlightAcrossHydration.store.loadInitialData();
    const secondTest = secondDraft.testDeepSeek();
    resolveInitialLoad(inFlightAcrossHydration.api, { settings: persistedSettings });
    await secondLoad;
    inFlightAcrossHydration.api.testDeepSeek
      .last()
      .resolve({ ok: true, message: 'late', model: '', baseUrl: '', latencyMs: 1 });
    await secondTest;
    expect(secondDraft.getSnapshot().deepSeekTestResult).toBeNull();

    const unchangedOnHydration = setup();
    const thirdDraft = createSettingsDraft({
      appStore: unchangedOnHydration.store,
      api: unchangedOnHydration.api.client,
    });
    const thirdLoad = unchangedOnHydration.store.loadInitialData();
    thirdDraft.setBaseUrl('https://early.test');
    thirdDraft.setModel('early-model');
    const thirdTest = thirdDraft.testDeepSeek();
    unchangedOnHydration.api.testDeepSeek
      .last()
      .resolve({ ok: true, message: 'kept', model: 'early-model', baseUrl: 'https://early.test', latencyMs: 1 });
    await thirdTest;
    resolveInitialLoad(unchangedOnHydration.api, { settings: persistedSettings });
    await thirdLoad;
    expect(thirdDraft.getSnapshot().deepSeekTestResult).toMatchObject({ ok: true, message: 'kept' });
  });
});

describe('Settings Draft Cookie Source', () => {
  it('tests the unsaved Cookie Source with the trimmed custom yt-dlp path', async () => {
    const { api, draft } = await loadedDraft();
    draft.setCookieMode('extension');
    draft.setYtDlpPath('  /draft/yt-dlp  ');

    const testing = draft.testCookies();
    expect(api.testCookies.last().args).toEqual([{ cookieSource: { mode: 'extension' }, ytDlpPath: '/draft/yt-dlp' }]);
    const response = { ok: true, mode: 'extension', message: 'Cookies 有效', latencyMs: 7 } as const;
    api.testCookies.last().resolve(response);
    await testing;
    expect(draft.getSnapshot().cookieTestResult).toEqual(response);

    draft.setYtDlpPath('   ');
    draft.setCookieMode('browser');
    draft.setCookieBrowser('firefox');
    const withoutPath = draft.testCookies();
    expect(api.testCookies.last().args).toEqual([{ cookieSource: { mode: 'browser', browser: 'firefox' } }]);
    api.testCookies.last().resolve(response);
    await withoutPath;
  });

  it('turns a rejected test into an unknown failure for the tested mode', async () => {
    const { api, draft } = await loadedDraft();
    const testing = draft.testCookies();
    api.testCookies.last().reject(new Error('请求超时'));
    await testing;
    expect(draft.getSnapshot().cookieTestResult).toEqual({
      ok: false,
      mode: 'browser',
      failure: { kind: 'unknown', message: '请求超时' },
      latencyMs: 0,
    });

    const unknown = draft.testCookies();
    api.testCookies.last().reject('boom');
    await unknown;
    expect(draft.getSnapshot().cookieTestResult).toMatchObject({ failure: { message: 'Cookies 有效性检测失败' } });
  });

  it('clears a stale result when the mode, browser, or custom yt-dlp path changes but not on other edits', async () => {
    const { api, draft } = await loadedDraft();
    const runFailingTest = async () => {
      const testing = draft.testCookies();
      api.testCookies.last().reject(new Error('fail'));
      await testing;
      expect(draft.getSnapshot().cookieTestResult).not.toBeNull();
    };

    await runFailingTest();
    draft.setFfmpegPath('/other/ffmpeg');
    expect(draft.getSnapshot().cookieTestResult).not.toBeNull();

    for (const editField of [
      () => draft.setCookieMode('extension'),
      () => draft.setCookieBrowser('firefox'),
      () => draft.setYtDlpPath('/other/yt-dlp'),
    ]) {
      await runFailingTest();
      editField();
      expect(draft.getSnapshot().cookieTestResult).toBeNull();
    }
  });

  it('drops test responses that return after a Cookie Source edit, a newer test, or disposal', async () => {
    const { api, draft } = await loadedDraft();
    const overtakenByEdit = draft.testCookies();
    draft.setYtDlpPath('/edited');
    api.testCookies.last().reject(new Error('late'));
    await overtakenByEdit;
    expect(draft.getSnapshot().cookieTestResult).toBeNull();

    const older = draft.testCookies();
    const olderCall = api.testCookies.last();
    const newer = draft.testCookies();
    api.testCookies.last().reject(new Error('newer'));
    await newer;
    olderCall.reject(new Error('older'));
    await older;
    expect(draft.getSnapshot().cookieTestResult).toMatchObject({ failure: { message: 'newer' } });

    const afterDispose = draft.testCookies();
    draft.dispose();
    api.testCookies.last().reject(new Error('after dispose'));
    await afterDispose;
    expect(draft.getSnapshot().cookieTestResult).toBeNull();
  });

  it('clears a pre-hydration test result and drops an in-flight test when initial hydration changes Cookie Source fields', async () => {
    const completedBeforeHydration = setup();
    const firstDraft = createSettingsDraft({
      appStore: completedBeforeHydration.store,
      api: completedBeforeHydration.api.client,
    });
    const firstLoad = completedBeforeHydration.store.loadInitialData();
    const firstTest = firstDraft.testCookies();
    completedBeforeHydration.api.testCookies.last().resolve({ ok: true, mode: 'none', message: 'ok', latencyMs: 1 });
    await firstTest;
    expect(firstDraft.getSnapshot().cookieTestResult).not.toBeNull();
    resolveInitialLoad(completedBeforeHydration.api, { settings: persistedSettings });
    await firstLoad;
    expect(firstDraft.getSnapshot().cookieTestResult).toBeNull();

    const inFlightAcrossHydration = setup();
    const secondDraft = createSettingsDraft({
      appStore: inFlightAcrossHydration.store,
      api: inFlightAcrossHydration.api.client,
    });
    const secondLoad = inFlightAcrossHydration.store.loadInitialData();
    const secondTest = secondDraft.testCookies();
    resolveInitialLoad(inFlightAcrossHydration.api, { settings: persistedSettings });
    await secondLoad;
    inFlightAcrossHydration.api.testCookies.last().resolve({ ok: true, mode: 'none', message: 'late', latencyMs: 1 });
    await secondTest;
    expect(secondDraft.getSnapshot().cookieTestResult).toBeNull();

    const unchangedOnHydration = setup();
    const thirdDraft = createSettingsDraft({
      appStore: unchangedOnHydration.store,
      api: unchangedOnHydration.api.client,
    });
    const thirdLoad = unchangedOnHydration.store.loadInitialData();
    thirdDraft.setCookieMode('extension');
    thirdDraft.setYtDlpPath('/early/yt-dlp');
    const thirdTest = thirdDraft.testCookies();
    unchangedOnHydration.api.testCookies.last().resolve({ ok: true, mode: 'extension', message: 'kept', latencyMs: 1 });
    await thirdTest;
    resolveInitialLoad(unchangedOnHydration.api, { settings: persistedSettings });
    await thirdLoad;
    expect(thirdDraft.getSnapshot().cookieTestResult).toMatchObject({ ok: true, message: 'kept' });
  });
});

describe('Settings Draft Cookie Source migration notice', () => {
  it('shows the notice from already-loaded settings, acknowledges it once, and dismisses it on a mode change', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ cookieMigrationNotice: true }) });
    const draft = createSettingsDraft({ appStore: store, api: api.client });
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(1);

    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await snapshotMatching(store, (s) => s.settings?.cookieMigrationNotice === false);
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);

    draft.setCookieBrowser('firefox');
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);
    draft.setCookieMode('extension');
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(false);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(1);
  });

  it('shows the notice once persisted settings arrive after the draft is created', async () => {
    const { api, store } = setup();
    const draft = createSettingsDraft({ appStore: store, api: api.client });
    const loading = store.loadInitialData();
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(false);

    resolveInitialLoad(api, { settings: makeSettings({ cookieMigrationNotice: true }) });
    await loading;
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(1);
  });

  it('neither shows nor acknowledges the notice when the settings carry none', async () => {
    const { api, draft } = await loadedDraft();
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(false);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(0);
  });
});
