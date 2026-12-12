import { createSettingsDraft } from '../../src/client/settingsDraft/index.js';
import { loadedStore } from './appStoreHarness.js';
import { makeSettings } from './fakeAppStoreApi.js';

export const persistedSettings = makeSettings({
  defaultDownloadDir: '/persisted',
  deepseek: { hasApiKey: true, apiKeyMasked: 'sk-****', baseUrl: 'https://persisted.test', model: 'persisted-model' },
  binaries: { ytDlpPath: '/persisted/yt-dlp', ffmpegPath: '/persisted/ffmpeg' },
  cookieSource: { mode: 'browser', browser: 'firefox' },
});

export async function loadedDraft() {
  const harness = await loadedStore({ settings: persistedSettings });
  const draft = createSettingsDraft({ appStore: harness.store, api: harness.api.client });
  return { ...harness, draft };
}
