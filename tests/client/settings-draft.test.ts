import { describe, expect, it } from 'vitest';
import { createSettingsDraft } from '../../src/client/settingsDraft/index.js';
import { loadedStore, resolveInitialLoad, setup } from '../helpers/appStoreHarness.js';
import { makeEnvironmentCheck, makeSettings } from '../helpers/fakeAppStoreApi.js';
import { loadedDraft, persistedSettings } from '../helpers/settingsDraftHarness.js';

describe('Settings Draft Companion Extension folder', () => {
  it('keeps the newest failure when an older request fails later', async () => {
    const { api, draft } = await loadedDraft();
    draft.setCookieMode('extension');
    const older = draft.openCompanionExtensionFolder();
    const olderCall = api.openCompanionExtensionFolder.last();
    const newer = draft.openCompanionExtensionFolder();
    api.openCompanionExtensionFolder.last().reject(new Error('new'));
    await newer;
    olderCall.reject(new Error('old'));
    await older;
    expect(draft.getSnapshot().extensionFolderError).toBe('new');
  });

  it('clears visible errors and ignores pending failures across Cookie Source mode changes', async () => {
    const { api, draft } = await loadedDraft();
    draft.setCookieMode('extension');
    const failed = draft.openCompanionExtensionFolder();
    api.openCompanionExtensionFolder.last().reject(new Error('failed'));
    await failed;
    draft.setCookieMode('none');
    expect(draft.getSnapshot().extensionFolderError).toBeNull();
    draft.setCookieMode('extension');
    const pending = draft.openCompanionExtensionFolder();
    draft.setCookieMode('browser');
    draft.setCookieMode('extension');
    api.openCompanionExtensionFolder.last().reject(new Error('late'));
    await pending;
    expect(draft.getSnapshot().extensionFolderError).toBeNull();
  });

  it('keeps the snapshot unchanged when a request fails after disposal', async () => {
    const { api, draft } = await loadedDraft();
    draft.setCookieMode('extension');
    const pending = draft.openCompanionExtensionFolder();
    draft.dispose();
    const snapshot = draft.getSnapshot();
    api.openCompanionExtensionFolder.last().reject(new Error('late'));
    await pending;
    expect(draft.getSnapshot()).toBe(snapshot);
  });

  it('reports an open failure and clears it immediately on retry', async () => {
    const { api, draft } = await loadedDraft();
    draft.setCookieMode('extension');
    const first = draft.openCompanionExtensionFolder();
    api.openCompanionExtensionFolder.last().reject(new Error('无法打开目录'));
    await first;
    expect(draft.getSnapshot().extensionFolderError).toBe('无法打开目录');

    const retry = draft.openCompanionExtensionFolder();
    expect(draft.getSnapshot().extensionFolderError).toBeNull();
    api.openCompanionExtensionFolder.last().resolve({ ok: true, folderPath: '/extension' });
    await retry;
    expect(draft.getSnapshot().extensionFolderError).toBeNull();
  });
});

describe('Settings Draft hydration', () => {
  it('keeps any field edited before persisted settings arrive and hydrates every untouched field', async () => {
    type DraftSnapshot = ReturnType<ReturnType<typeof createSettingsDraft>['getSnapshot']>;
    const hydratedFromPersisted: Partial<DraftSnapshot> = {
      defaultDownloadDir: '/persisted',
      apiKeyInput: '',
      clearSavedApiKey: false,
      baseUrl: 'https://persisted.test',
      model: 'persisted-model',
      ytDlpPath: '/persisted/yt-dlp',
      ffmpegPath: '/persisted/ffmpeg',
      cookieMode: 'browser',
      cookieBrowser: 'firefox',
    };

    const cases: Array<{
      apply: (draft: ReturnType<typeof createSettingsDraft>) => void;
      expected: Partial<DraftSnapshot>;
    }> = [
      { apply: (d) => d.setDefaultDownloadDir('/early'), expected: { defaultDownloadDir: '/early' } },
      { apply: (d) => d.setApiKeyInput('sk-early'), expected: { apiKeyInput: 'sk-early' } },
      { apply: (d) => d.markSavedApiKeyForRemoval(), expected: { clearSavedApiKey: true } },
      { apply: (d) => d.setBaseUrl('https://early.test'), expected: { baseUrl: 'https://early.test' } },
      { apply: (d) => d.setModel('early-model'), expected: { model: 'early-model' } },
      { apply: (d) => d.setYtDlpPath('/early/yt-dlp'), expected: { ytDlpPath: '/early/yt-dlp' } },
      { apply: (d) => d.setFfmpegPath('/early/ffmpeg'), expected: { ffmpegPath: '/early/ffmpeg' } },
      { apply: (d) => d.setCookieMode('extension'), expected: { cookieMode: 'extension' } },
      { apply: (d) => d.setCookieBrowser('firefox'), expected: { cookieMode: 'none', cookieBrowser: 'firefox' } },
    ];

    for (const { apply, expected } of cases) {
      const { api, store } = setup();
      const draft = createSettingsDraft({ appStore: store, api: api.client });
      const loading = store.loadInitialData();

      apply(draft);
      resolveInitialLoad(api, { settings: persistedSettings });
      await loading;

      expect(draft.getSnapshot()).toMatchObject({ ...hydratedFromPersisted, ...expected });
    }
  });

  it('starts from already-loaded settings and follows later background settings updates', async () => {
    const { api, store } = await loadedStore({ settings: persistedSettings });
    const draft = createSettingsDraft({ appStore: store, api: api.client });
    expect(draft.getSnapshot()).toMatchObject({ defaultDownloadDir: '/persisted', cookieMode: 'browser' });

    const reloading = store.loadInitialData();
    resolveInitialLoad(api, { settings: makeSettings({ defaultDownloadDir: '/background' }) });
    await reloading;

    expect(store.getSnapshot().settings?.defaultDownloadDir).toBe('/background');
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/background');
  });
});

describe('Settings Draft save', () => {
  it('saves only changed fields across page visits and retains edits made while queued', async () => {
    const { api, store, draft } = await loadedDraft();
    draft.setDefaultDownloadDir('/new');
    const saving = draft.save();
    draft.dispose();
    const next = createSettingsDraft({ appStore: store, api: api.client });
    next.setModel('queued');
    const queued = next.save();
    next.setModel('later');
    const saved = { ...persistedSettings, defaultDownloadDir: '/new' };
    api.updateSettings.last().resolve(saved);
    await saving;
    expect(next.getSnapshot()).toMatchObject({ defaultDownloadDir: '/new', model: 'later' });
    expect(api.updateSettings.last().args).toEqual([{ deepseek: { model: 'queued' } }]);
    api.updateSettings.last().resolve({ ...saved, deepseek: { ...saved.deepseek, model: 'queued' } });
    await queued;
    expect(store.getSnapshot().settings?.deepseek.model).toBe('queued');
    expect(next.getSnapshot().model).toBe('later');
  });

  it('accepts normalized fields without clearing later edits and sends an empty patch when clean', async () => {
    const { api, draft } = await loadedDraft();
    draft.setDefaultDownloadDir(' /root ');
    const first = draft.save();
    draft.setModel('newer');
    const saved = { ...persistedSettings, defaultDownloadDir: '/normalized' };
    api.updateSettings.last().resolve(saved);
    await first;
    expect(draft.getSnapshot()).toMatchObject({ defaultDownloadDir: '/normalized', model: 'newer' });
    const second = draft.save();
    expect(api.updateSettings.last().args).toEqual([{ deepseek: { model: 'newer' } }]);
    const updated = { ...saved, deepseek: { ...saved.deepseek, model: 'newer' } };
    api.updateSettings.last().resolve(updated);
    await second;
    const unchanged = draft.save();
    expect(api.updateSettings.last().args).toEqual([{}]);
    api.updateSettings.last().resolve(updated);
    await unchanged;
  });

  it('keeps Cookie Source together across updates and sends only the selected groups', async () => {
    const { api, draft, store } = await loadedDraft();
    draft.setCookieBrowser('firefox');
    draft.markSavedApiKeyForRemoval();
    const load = store.loadInitialData();
    resolveInitialLoad(api, { settings: makeSettings({ cookieSource: { mode: 'extension' } }) });
    await load;
    expect(draft.getSnapshot().cookieMode).toBe('browser');
    const saving = draft.save();
    expect(api.updateSettings.last().args).toEqual([
      {
        cookieSource: { mode: 'browser', browser: 'firefox' },
        deepseek: { apiKey: '', clearApiKey: true },
      },
    ]);
    draft.setApiKeyInput('new');
    api.updateSettings.last().resolve(persistedSettings);
    await saving;
    const next = draft.save();
    expect(api.updateSettings.last().args).toEqual([{ deepseek: { apiKey: 'new', clearApiKey: false } }]);
    api.updateSettings.last().resolve(persistedSettings);
    await next;
  });

  it('reports the latest save failure even after further edits', async () => {
    const { api, draft } = await loadedDraft();
    draft.setModel('first');
    const saving = draft.save();
    draft.setFfmpegPath('/edited');
    api.updateSettings.last().reject(new Error('offline'));
    await saving;
    expect(draft.getSnapshot()).toMatchObject({ saveError: 'offline', ffmpegPath: '/edited' });
  });

  it.each([true, false])(
    'keeps the last successful settings and the failed draft separately, reopened %s',
    async (reopen) => {
      const { api, draft, store } = await loadedDraft();
      draft.setModel('first');
      const first = draft.save();
      const saved = { ...persistedSettings, deepseek: { ...persistedSettings.deepseek, model: 'first' } };
      if (reopen) draft.dispose();
      const current = reopen ? createSettingsDraft({ appStore: store, api: api.client }) : draft;
      current.setModel('second');
      const second = current.save();
      api.updateSettings.last().resolve(saved);
      await first;
      expect(api.updateSettings.last().args).toEqual([{ deepseek: { model: 'second' } }]);
      api.updateSettings.last().reject(new Error('offline'));
      await second;
      expect(store.getSnapshot().settings).toEqual(saved);
      expect(current.getSnapshot()).toMatchObject({ model: 'second', saveError: 'offline' });
    },
  );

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

  it('resets edited fields to the saved settings and ignores a slower initial load that settles later', async () => {
    const { api, store } = setup();
    const draft = createSettingsDraft({ appStore: store, api: api.client });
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

  it('does not notify for a superseded failure after leaving Settings', async () => {
    const { api, draft } = await loadedDraft();
    draft.setModel('first');
    const first = draft.save();
    draft.setModel('second');
    const second = draft.save();
    draft.dispose();
    api.updateSettings.last().reject(new Error('old failure'));
    expect(await first).toEqual({ saved: false });
    api.updateSettings.last().reject(new Error('current failure'));
    expect(await second).toEqual({ saved: false, detachedError: 'current failure' });
  });

  it('reports saved: false and drops a save response returning after newer edits, a newer save, or disposal', async () => {
    const { api, draft } = await loadedDraft();
    const overtakenByEdit = draft.save();
    draft.setModel('newer-model');
    api.updateSettings
      .last()
      .resolve(makeSettings({ deepseek: { ...persistedSettings.deepseek, model: 'saved-model' } }));
    expect(await overtakenByEdit).toEqual({ saved: false });
    expect(draft.getSnapshot().model).toBe('newer-model');

    const olderFailure = draft.save();
    draft.setModel('final-saved-model');
    const supersedingSave = draft.save();
    api.updateSettings.last().reject(new Error('stale failure'));
    expect(await olderFailure).toEqual({ saved: false });
    api.updateSettings
      .last()
      .resolve(makeSettings({ deepseek: { ...persistedSettings.deepseek, model: 'final-saved-model' } }));
    expect(await supersedingSave).toEqual({ saved: true });
    expect(draft.getSnapshot()).toMatchObject({ model: 'final-saved-model', saveError: null });

    const resolvedAfterDispose = draft.save();
    draft.dispose();
    api.updateSettings
      .last()
      .resolve(makeSettings({ deepseek: { ...persistedSettings.deepseek, model: 'after-dispose' } }));
    expect(await resolvedAfterDispose).toEqual({ saved: false });
    expect(draft.getSnapshot()).toMatchObject({ model: 'final-saved-model', saveError: null });

    const second = await loadedDraft();
    const rejectedAfterDispose = second.draft.save();
    second.draft.dispose();
    second.api.updateSettings.last().reject(new Error('late failure'));
    expect(await rejectedAfterDispose).toEqual({ saved: false, detachedError: 'late failure' });
    expect(second.draft.getSnapshot().saveError).toBeNull();
  });
});

describe('Settings Draft folder picking', () => {
  it('fills the Download Root with the picked folder so initial hydration preserves it, and ignores cancellation', async () => {
    const { api, store } = setup();
    const draft = createSettingsDraft({ appStore: store, api: api.client });
    const loading = store.loadInitialData();

    const cancelled = draft.pickFolder();
    expect(api.pickFolder.last().args).toEqual([undefined]);
    api.pickFolder.last().resolve({ cancelled: true, path: null });
    await cancelled;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('');

    const picking = draft.pickFolder();
    api.pickFolder.last().resolve({ cancelled: false, path: '/picked' });
    await picking;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/picked');

    resolveInitialLoad(api, { settings: persistedSettings });
    await loading;
    expect(draft.getSnapshot()).toMatchObject({
      defaultDownloadDir: '/picked',
      baseUrl: 'https://persisted.test',
      model: 'persisted-model',
      ffmpegPath: '/persisted/ffmpeg',
    });

    const cancelledAfterLoad = draft.pickFolder();
    expect(api.pickFolder.last().args).toEqual(['/picked']);
    api.pickFolder.last().resolve({ cancelled: true, path: null });
    await cancelledAfterLoad;
    expect(draft.getSnapshot().defaultDownloadDir).toBe('/picked');

    const saving = draft.save();
    expect(api.updateSettings.last().args[0]).toMatchObject({ defaultDownloadDir: '/picked' });
    api.updateSettings.last().resolve(persistedSettings);
    await saving;
    expect(store.getSnapshot().settings).toEqual(persistedSettings);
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

  it('warms up the folder picker once on start, ignores warmup failure, and skips warmup after dispose', async () => {
    const { api, draft } = await loadedDraft();
    expect(api.warmupFolderPicker.calls).toHaveLength(0);

    draft.start();
    draft.start();
    expect(api.warmupFolderPicker.calls).toHaveLength(1);
    api.warmupFolderPicker.last().reject(new Error('warmup failed'));
    await Promise.resolve();

    const disposedDraft = await loadedDraft();
    disposedDraft.draft.dispose();
    disposedDraft.draft.start();
    expect(disposedDraft.api.warmupFolderPicker.calls).toHaveLength(0);
  });
});
