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
