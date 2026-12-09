import { describe, expect, it } from 'vitest';
import { createSettingsDraft } from '../../src/client/settingsDraft/index.js';
import { makeEnvironmentCheck, makeSettings } from '../helpers/fakeAppStoreApi.js';
import { loadedStore, resolveInitialLoad, setup } from '../helpers/appStoreHarness.js';

const persisted = makeSettings({
  defaultDownloadDir: '/persisted',
  deepseek: { hasApiKey: true, apiKeyMasked: 'sk-****', baseUrl: 'https://persisted.test', model: 'persisted-model' },
  binaries: { ytDlpPath: '/persisted/yt-dlp', ffmpegPath: '/persisted/ffmpeg' },
  cookieSource: { mode: 'browser', browser: 'firefox' },
});

describe('Settings Draft hydration', () => {
  it('keeps fields edited before persisted settings arrive and hydrates the untouched ones', async () => {
    const { api, store } = setup();
    const draft = createSettingsDraft({ appStore: store });
    const loading = store.loadInitialData();

    draft.setDefaultDownloadDir('/early');
    draft.setFfmpegPath('/early/ffmpeg');
    draft.setCookieMode('extension');
    resolveInitialLoad(api, { settings: persisted });
    await loading;

    expect(draft.getSnapshot()).toMatchObject({
      defaultDownloadDir: '/early',
      apiKeyInput: '',
      clearSavedApiKey: false,
      baseUrl: 'https://persisted.test',
      model: 'persisted-model',
      ytDlpPath: '/persisted/yt-dlp',
      ffmpegPath: '/early/ffmpeg',
      cookieMode: 'extension',
      cookieBrowser: 'firefox',
    });
  });

  it('starts from already-loaded settings and ignores later background settings updates', async () => {
    const { api, store } = await loadedStore({ settings: persisted });
    const draft = createSettingsDraft({ appStore: store });
    expect(draft.getSnapshot()).toMatchObject({ defaultDownloadDir: '/persisted', cookieMode: 'browser' });

    const reloading = store.loadInitialData();
    resolveInitialLoad(api, { settings: makeSettings({ defaultDownloadDir: '/background' }) });
    await reloading;

    expect(store.getSnapshot().settings?.defaultDownloadDir).toBe('/background');
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/persisted');
  });
});

async function loadedDraft() {
  const harness = await loadedStore({ settings: persisted });
  const draft = createSettingsDraft({ appStore: harness.store });
  return { ...harness, draft };
}

describe('Settings Draft save', () => {
  it('saves the normalized draft in one request and resets every field from the returned settings', async () => {
    const { api, draft } = await loadedDraft();
    draft.setDefaultDownloadDir('  /new/root  ');
    draft.setApiKeyInput('sk-new');
    draft.setBaseUrl('https://draft.test');
    draft.setModel('draft-model');
    draft.setYtDlpPath('  /draft/yt-dlp ');
    draft.setFfmpegPath(' /draft/ffmpeg ');
    draft.setCookieMode('browser');
    draft.setCookieBrowser('firefox');

    const saving = draft.save();
    expect(api.updateSettings.calls).toHaveLength(1);
    expect(api.updateSettings.last().args).toEqual([
      {
        defaultDownloadDir: '/new/root',
        deepseek: { apiKey: 'sk-new', baseUrl: 'https://draft.test', model: 'draft-model', clearApiKey: false },
        binaries: { ytDlpPath: '/draft/yt-dlp', ffmpegPath: '/draft/ffmpeg' },
        cookieSource: { mode: 'browser', browser: 'firefox' },
      },
    ]);
    api.updateSettings
      .last()
      .resolve(makeSettings({ defaultDownloadDir: '/server/root', cookieSource: { mode: 'extension' } }));
    const outcome = await saving;

    expect(outcome.saved).toBe(true);
    expect(api.fetchEnvironmentCheck.last().args).toEqual([{ refresh: false }]);
    expect(draft.getSnapshot()).toMatchObject({
      defaultDownloadDir: '/server/root',
      apiKeyInput: '',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      ytDlpPath: '',
      ffmpegPath: '',
      cookieMode: 'extension',
      saveError: null,
    });
  });

  it('clears dirty flags so a save during the initial load resets edited fields too', async () => {
    const { api, store } = setup();
    const draft = createSettingsDraft({ appStore: store });
    const loading = store.loadInitialData();
    const initialSettings = api.fetchSettings.last();
    const initialCheck = api.fetchEnvironmentCheck.last();
    draft.setDefaultDownloadDir('/early');

    const saving = draft.save();
    api.updateSettings.last().resolve(makeSettings({ defaultDownloadDir: '/saved' }));
    await saving;
    initialSettings.resolve(makeSettings({ defaultDownloadDir: '/stale' }));
    initialCheck.resolve(makeEnvironmentCheck());
    api.fetchJobs.last().resolve({ jobs: [], revision: 0 });
    await loading;

    expect(draft.getSnapshot().defaultDownloadDir).toBe('/saved');
  });

  it('keeps unsaved edits and reports the save error until the next edit', async () => {
    const { api, draft } = await loadedDraft();
    draft.setModel('draft-model');

    const saving = draft.save();
    api.updateSettings.last().reject(new Error('下载目录不可写'));
    const outcome = await saving;

    expect(outcome.saved).toBe(false);
    expect(draft.getSnapshot()).toMatchObject({ model: 'draft-model', saveError: '下载目录不可写' });
    draft.setFfmpegPath('/other');
    expect(draft.getSnapshot().saveError).toBeNull();
  });

  it('drops a save response that returns after newer edits or after disposal', async () => {
    const { api, draft } = await loadedDraft();
    const saving = draft.save();
    draft.setModel('newer-model');
    api.updateSettings.last().resolve(makeSettings({ deepseek: { ...persisted.deepseek, model: 'saved-model' } }));
    await saving;
    expect(draft.getSnapshot().model).toBe('newer-model');

    const failing = draft.save();
    draft.dispose();
    api.updateSettings.last().reject(new Error('late failure'));
    await failing;
    expect(draft.getSnapshot().saveError).toBeNull();
  });
});

describe('Settings Draft folder picking', () => {
  it('fills and dirties the Download Root with the picked folder and ignores cancellation', async () => {
    const { api, store, draft } = await loadedDraft();

    const cancelled = draft.pickFolder();
    expect(api.pickFolder.last().args).toEqual(['/persisted']);
    api.pickFolder.last().resolve({ cancelled: true, path: null });
    await cancelled;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/persisted');

    const picking = draft.pickFolder();
    api.pickFolder.last().resolve({ cancelled: false, path: '/picked' });
    await picking;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/picked');

    const saving = draft.save();
    expect(api.updateSettings.last().args[0]).toMatchObject({ defaultDownloadDir: '/picked' });
    api.updateSettings.last().resolve(persisted);
    await saving;
    expect(store.getSnapshot().settings).toEqual(persisted);
  });

  it('reports picker errors and clears them on retry or manual edit', async () => {
    const { api, draft } = await loadedDraft();
    const failing = draft.pickFolder();
    api.pickFolder.last().reject(new Error('没有可用的文件夹选择器'));
    await failing;
    expect(draft.getSnapshot().pickError).toBe('没有可用的文件夹选择器');

    const retry = draft.pickFolder();
    expect(draft.getSnapshot().pickError).toBeNull();
    api.pickFolder.last().reject(new Error('again'));
    await retry;
    expect(draft.getSnapshot().pickError).toBe('again');

    draft.setDefaultDownloadDir('/typed');
    expect(draft.getSnapshot().pickError).toBeNull();
  });

  it('drops picker responses that return after a manual edit, a newer pick, or disposal', async () => {
    const { api, draft } = await loadedDraft();
    const overtakenByEdit = draft.pickFolder();
    draft.setDefaultDownloadDir('/typed');
    api.pickFolder.last().resolve({ cancelled: false, path: '/late' });
    await overtakenByEdit;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/typed');

    const older = draft.pickFolder();
    const olderCall = api.pickFolder.last();
    const newer = draft.pickFolder();
    api.pickFolder.last().resolve({ cancelled: false, path: '/newer' });
    await newer;
    olderCall.reject(new Error('older failure'));
    await older;
    expect(draft.getSnapshot()).toMatchObject({ defaultDownloadDir: '/newer', pickError: null });

    const afterDispose = draft.pickFolder();
    draft.dispose();
    api.pickFolder.last().resolve({ cancelled: false, path: '/after-dispose' });
    await afterDispose;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/newer');
  });
});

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
});

describe('Settings Draft Cookie Source migration notice', () => {
  it('shows the notice from already-loaded settings, acknowledges it once, and dismisses it on a mode change', async () => {
    const { api, store } = await loadedStore({ settings: makeSettings({ cookieMigrationNotice: true }) });
    const draft = createSettingsDraft({ appStore: store });
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(1);

    api.markCookieMigrationNoticeSeen.last().resolve(makeSettings({ cookieMigrationNotice: false }));
    await Promise.resolve();
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);

    draft.setCookieBrowser('firefox');
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(true);
    draft.setCookieMode('extension');
    expect(draft.getSnapshot().showCookieMigrationNotice).toBe(false);
    expect(api.markCookieMigrationNoticeSeen.calls).toHaveLength(1);
  });

  it('shows the notice once persisted settings arrive after the draft is created', async () => {
    const { api, store } = setup();
    const draft = createSettingsDraft({ appStore: store });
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
