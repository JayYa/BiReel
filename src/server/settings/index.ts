import { isRecord } from '../../shared/guards.js';
import type {
  AppConfig,
  CookiesTestResponse,
  DeepSeekConfig,
  DeepSeekTestResponse,
  OpenCompanionExtensionFolderResponse,
  PickFolderResponse,
  PublicSettings,
  SyncedCookiesStatus,
} from '../../shared/types.js';
import { resolveCompanionExtensionDir } from '../companionExtension.js';
import type { DesktopShell } from '../desktopShell/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { CookieTestTarget, YtDlpSettings } from '../ytDlp/index.js';
import { deepSeekBaseUrlProblem, deepSeekDraftOf, resolveDeepSeekDraft } from './deepSeekDraft.js';
import { SettingsStore } from './settingsStore.js';

export { isTranslationConfigured } from './deepSeekDraft.js';

export interface CreateSettingsOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostPlatform: HostPlatform;
  desktopShell: Pick<DesktopShell, 'warmupFolderPicker' | 'pickFolder' | 'openFolder'>;
  testCookies: (target: CookieTestTarget) => Promise<CookiesTestResponse>;
  testDeepSeek: (config: DeepSeekConfig) => Promise<DeepSeekTestResponse>;
}

export interface Settings {
  readonly dataDir: string;
  ensureDataDir(): Promise<void>;
  ensureLoaded(): Promise<AppConfig>;
  getConfig(): Promise<AppConfig>;
  getPublicSettings(): Promise<PublicSettings>;
  update(input: unknown): Promise<PublicSettings>;
  markCookieMigrationNoticeSeen(): Promise<PublicSettings>;
  readYtDlpSettings(): Promise<YtDlpSettings>;
  warmupFolderPicker(): void;
  pickFolder(input: unknown): Promise<PickFolderResponse>;
  testCookies(input: unknown): Promise<CookiesTestResponse>;
  testDeepSeek(input: unknown): Promise<DeepSeekTestResponse>;
  openCompanionExtensionFolder(): Promise<OpenCompanionExtensionFolderResponse>;
  receiveSyncedCookiesPush(origin: string | undefined, body: unknown): Promise<SyncedCookiesStatus>;
}

export function createSettings(options: CreateSettingsOptions): Settings {
  const { desktopShell, testCookies, testDeepSeek } = options;
  const store = new SettingsStore({
    dataDir: options.dataDir,
    defaultDownloadDir: options.defaultDownloadDir,
    hostPlatform: options.hostPlatform,
  });

  return {
    dataDir: store.dataDir,
    ensureDataDir: () => store.ensureDataDir(),
    ensureLoaded: () => store.ensureLoaded(),
    getConfig: () => store.getConfig(),
    getPublicSettings: () => store.getPublicSettings(),
    update: (input) => store.update(input),
    markCookieMigrationNoticeSeen: () => store.markCookieMigrationNoticeSeen(),
    readYtDlpSettings: () => store.readYtDlpSettings(),
    warmupFolderPicker: () => desktopShell.warmupFolderPicker(),

    async pickFolder(input) {
      const requestedDir = isRecord(input) && typeof input.initialDir === 'string' ? input.initialDir.trim() : '';
      const selected = await desktopShell.pickFolder(requestedDir || (await store.getConfig()).defaultDownloadDir);
      return { cancelled: selected === null, path: selected };
    },

    async testCookies(input) {
      return testCookies(await store.resolveCookieTestTarget(input));
    },

    async testDeepSeek(input) {
      const config = resolveDeepSeekDraft((await store.ensureLoaded()).deepseek, deepSeekDraftOf(input));
      const message = config.apiKey
        ? deepSeekBaseUrlProblem(config.baseUrl)
        : '请先填写或保存 DeepSeek API Key 后再进行连通性测试';
      if (message) {
        return { ok: false, message, model: config.model, baseUrl: config.baseUrl, latencyMs: 0 };
      }
      return testDeepSeek(config);
    },

    async openCompanionExtensionFolder() {
      const folderPath = resolveCompanionExtensionDir();
      await desktopShell.openFolder(folderPath).catch((err: unknown) => {
        throw new Error(`打开扩展文件夹失败：${err instanceof Error ? err.message : String(err)}`, { cause: err });
      });
      return { ok: true, folderPath };
    },

    receiveSyncedCookiesPush: (origin, body) => store.receiveSyncedCookiesPush(origin, body),
  };
}
