import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '../../shared/guards.js';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type AppConfig,
  type CookieSource,
  type CookiesTestResponse,
  type SupportedBrowser,
  type DeepSeekTestResponse,
  type DeepSeekConfig,
  type PublicSettings,
  type SettingsUpdateInput,
  type SyncedCookiesStatus,
} from '../../shared/types.js';
import { atomicWriteText } from '../atomicWrite.js';
import { CodedError } from '../codedError.js';
import { isErrnoCode } from '../errno.js';
import { ensurePrivateDir, privateFileModes, type PrivateFileModes } from './filePermissions.js';
import { type HostPlatform } from '../hostPlatform.js';
import {
  isRetiredCookieSource,
  RETIRED_UPLOADED_COOKIES_FILE,
  sanitizeCookieSource,
  validateCookieSourceInput,
} from './cookieSource.js';
import {
  deepSeekBaseUrlProblem,
  deepSeekDraftOf,
  isTranslationConfigured,
  resolveDeepSeekDraft,
} from './deepSeekDraft.js';
import { resolveDefaultDataDir, resolveDefaultDownloadDir } from './platformDirs.js';
import { SyncedCookiesStore } from './syncedCookies.js';

export {
  COMPANION_EXTENSION_ORIGIN,
  COMPANION_EXTENSION_IDENTITY,
  resolveCompanionExtensionDir,
} from './syncedCookies.js';

export type ResolvedCookieSource =
  | { mode: 'none' }
  | { mode: 'browser'; browser: SupportedBrowser }
  | { mode: 'extension'; cookiesFile: string | null };

export interface CookieTestTarget {
  cookies: ResolvedCookieSource;
  ytDlpPath?: string;
}

export { isTranslationConfigured } from './deepSeekDraft.js';

export interface CreateSettingsOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostPlatform: HostPlatform;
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
  readCookieSource(): Promise<ResolvedCookieSource>;
  testCookies(input: unknown): Promise<CookiesTestResponse>;
  testDeepSeek(input: unknown): Promise<DeepSeekTestResponse>;
  receiveSyncedCookiesPush(origin: string | undefined, body: unknown): Promise<SyncedCookiesStatus>;
}

const DEFAULT_DEEPSEEK_CONFIG: DeepSeekConfig = {
  apiKey: '',
  baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
  model: DEFAULT_DEEPSEEK_MODEL,
};

const recordOf = (input: unknown): Record<string, unknown> => (isRecord(input) ? input : {});

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return '';
  return trimmed.length <= 8 ? `${trimmed.slice(0, 2)}****` : `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

class SettingsSaveError extends CodedError<'SETTINGS_SAVE_FAILED'> {
  constructor(message: string) {
    super('SETTINGS_SAVE_FAILED', message);
  }
}

function settingsUpdateInputOf(body: unknown): SettingsUpdateInput {
  const raw = recordOf(body);
  const rawBin = isRecord(raw.binaries) ? raw.binaries : undefined;
  return {
    ...(typeof raw.defaultDownloadDir === 'string' ? { defaultDownloadDir: raw.defaultDownloadDir } : {}),
    ...(isRecord(raw.deepseek) ? { deepseek: deepSeekDraftOf(raw.deepseek) } : {}),
    ...(rawBin
      ? {
          binaries: {
            ...(typeof rawBin.ytDlpPath === 'string' ? { ytDlpPath: rawBin.ytDlpPath } : {}),
            ...(typeof rawBin.ffmpegPath === 'string' ? { ffmpegPath: rawBin.ffmpegPath } : {}),
          },
        }
      : {}),
    ...(raw.cookieSource !== undefined ? { cookieSource: validateCookieSourceInput(raw.cookieSource) } : {}),
  };
}

export function createSettings(options: CreateSettingsOptions): Settings {
  return new FileSettings(options);
}

class FileSettings implements Settings {
  private readonly checkCookies: CreateSettingsOptions['testCookies'];
  private readonly testDeepSeekConnection: CreateSettingsOptions['testDeepSeek'];
  readonly dataDir: string;
  private readonly settingsFilePath: string;
  private readonly syncedCookies: SyncedCookiesStore;
  private readonly fallbackDownloadDir: string;
  private readonly privateModes: PrivateFileModes | null;
  private config: AppConfig;
  private loaded = false;
  private loadPromise: Promise<AppConfig> | null = null;
  private mutationChain: Promise<void> = Promise.resolve();

  constructor(options: CreateSettingsOptions) {
    this.checkCookies = options.testCookies;
    this.testDeepSeekConnection = options.testDeepSeek;
    const host = options.hostPlatform;
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDefaultDataDir(host);
    this.settingsFilePath = path.join(this.dataDir, 'settings.json');
    this.fallbackDownloadDir = options.defaultDownloadDir
      ? path.resolve(options.defaultDownloadDir)
      : resolveDefaultDownloadDir(host);
    this.privateModes = privateFileModes(host);
    this.syncedCookies = new SyncedCookiesStore({
      dataDir: this.dataDir,
      privateModes: this.privateModes,
      clock: host.clock,
    });
    this.config = this.createDefaultConfig();
  }

  async ensureDataDir(): Promise<void> {
    await ensurePrivateDir(this.dataDir, this.privateModes);
  }

  private async runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationChain.then(task, task);
    this.mutationChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private createDefaultConfig(): AppConfig {
    return {
      version: 1,
      defaultDownloadDir: this.fallbackDownloadDir,
      deepseek: { ...DEFAULT_DEEPSEEK_CONFIG },
      binaries: { ytDlpPath: '', ffmpegPath: '' },
      cookieSource: { mode: 'extension' },
      cookieMigrationNotice: false,
    };
  }

  async ensureLoaded(): Promise<AppConfig> {
    if (this.loaded) return this.config;
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const parsed = recordOf(JSON.parse(await fs.readFile(this.settingsFilePath, 'utf8')));
        const bin = recordOf(parsed.binaries);
        const ds = resolveDeepSeekDraft(DEFAULT_DEEPSEEK_CONFIG, deepSeekDraftOf(parsed.deepseek));
        this.config = {
          version: 1,
          defaultDownloadDir:
            typeof parsed.defaultDownloadDir === 'string' && parsed.defaultDownloadDir.trim()
              ? parsed.defaultDownloadDir.trim()
              : this.fallbackDownloadDir,
          deepseek: deepSeekBaseUrlProblem(ds.baseUrl) ? { ...ds, baseUrl: DEFAULT_DEEPSEEK_BASE_URL } : ds,
          binaries: {
            ytDlpPath: typeof bin.ytDlpPath === 'string' ? bin.ytDlpPath.trim() : '',
            ffmpegPath: typeof bin.ffmpegPath === 'string' ? bin.ffmpegPath.trim() : '',
          },
          cookieSource: sanitizeCookieSource(parsed.cookieSource),
          cookieMigrationNotice: parsed.cookieMigrationNotice === true,
        };
        if (isRetiredCookieSource(parsed.cookieSource)) {
          this.config.cookieSource = { mode: 'none' };
          this.config.cookieMigrationNotice = true;
          await this.persist(this.config);
        }
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) throw err;
        this.config = this.createDefaultConfig();
      }
      await fs.rm(path.join(this.dataDir, RETIRED_UPLOADED_COOKIES_FILE), { force: true });
      this.loaded = true;
      return this.config;
    })();
    try {
      return await this.loadPromise;
    } finally {
      this.loadPromise = null;
    }
  }

  async getConfig(): Promise<AppConfig> {
    return structuredClone(await this.ensureLoaded());
  }

  async getPublicSettings(): Promise<PublicSettings> {
    const cfg = await this.ensureLoaded();
    return {
      defaultDownloadDir: cfg.defaultDownloadDir,
      dataDir: this.dataDir,
      deepseek: {
        hasApiKey: cfg.deepseek.apiKey.trim().length > 0,
        apiKeyMasked: maskApiKey(cfg.deepseek.apiKey),
        baseUrl: cfg.deepseek.baseUrl,
        model: cfg.deepseek.model,
      },
      translationConfigured: isTranslationConfigured(cfg),
      binaries: { ...cfg.binaries },
      cookieSource: structuredClone(cfg.cookieSource),
      syncedCookies: await this.syncedCookies.status(),
      cookieMigrationNotice: cfg.cookieMigrationNotice,
    };
  }

  async receiveSyncedCookiesPush(origin: string | undefined, body: unknown): Promise<SyncedCookiesStatus> {
    return this.syncedCookies.receivePush(origin, body);
  }

  private async resolveCookieSource(source: CookieSource): Promise<ResolvedCookieSource> {
    if (source.mode === 'extension') return { mode: 'extension', cookiesFile: await this.syncedCookies.fileIfSynced() };
    if (source.mode === 'browser') return { mode: 'browser', browser: source.browser };
    return { mode: 'none' };
  }

  async readCookieSource(): Promise<ResolvedCookieSource> {
    return this.resolveCookieSource((await this.ensureLoaded()).cookieSource);
  }

  async testCookies(input: unknown): Promise<CookiesTestResponse> {
    const raw = recordOf(input);
    const draftSource = raw.cookieSource !== undefined ? validateCookieSourceInput(raw.cookieSource) : undefined;
    const draftPath = typeof raw.ytDlpPath === 'string' ? raw.ytDlpPath.trim() : '';
    const cookieSource = draftSource ? await this.resolveCookieSource(draftSource) : await this.readCookieSource();
    return this.checkCookies({ cookies: cookieSource, ...(draftPath ? { ytDlpPath: draftPath } : {}) });
  }

  async testDeepSeek(input: unknown): Promise<DeepSeekTestResponse> {
    const config = resolveDeepSeekDraft((await this.ensureLoaded()).deepseek, deepSeekDraftOf(input));
    const message = config.apiKey
      ? deepSeekBaseUrlProblem(config.baseUrl)
      : '请先填写或保存 DeepSeek API Key 后再进行连通性测试';
    if (message) {
      return { ok: false, message, model: config.model, baseUrl: config.baseUrl, latencyMs: 0 };
    }
    return this.testDeepSeekConnection(config);
  }

  async update(input: unknown): Promise<PublicSettings> {
    const patch = settingsUpdateInputOf(input);
    return this.runExclusive(async () => {
      const next: AppConfig = structuredClone(await this.ensureLoaded());
      if (typeof patch.defaultDownloadDir === 'string') {
        const trimmed = patch.defaultDownloadDir.trim();
        if (!trimmed) throw new SettingsSaveError('默认下载路径不能为空');
        next.defaultDownloadDir = trimmed;
      }
      if (patch.deepseek) {
        next.deepseek = resolveDeepSeekDraft(next.deepseek, patch.deepseek);
        const problem = deepSeekBaseUrlProblem(next.deepseek.baseUrl);
        if (problem) throw new SettingsSaveError(problem);
      }
      if (patch.binaries) {
        if (typeof patch.binaries.ytDlpPath === 'string') next.binaries.ytDlpPath = patch.binaries.ytDlpPath.trim();
        if (typeof patch.binaries.ffmpegPath === 'string') next.binaries.ffmpegPath = patch.binaries.ffmpegPath.trim();
      }
      if (patch.cookieSource !== undefined) {
        next.cookieSource = patch.cookieSource;
        next.cookieMigrationNotice = false;
      }
      await this.persist(next);
      this.config = next;
      this.loaded = true;
      return this.getPublicSettings();
    });
  }

  async markCookieMigrationNoticeSeen(): Promise<PublicSettings> {
    return this.runExclusive(async () => {
      const current = await this.ensureLoaded();
      if (current.cookieMigrationNotice) {
        const next: AppConfig = { ...structuredClone(current), cookieMigrationNotice: false };
        await this.persist(next);
        this.config = next;
      }
      return this.getPublicSettings();
    });
  }

  private async persist(config: AppConfig): Promise<void> {
    await this.ensureDataDir();
    await atomicWriteText(this.settingsFilePath, JSON.stringify(config, null, 2), { mode: this.privateModes?.file });
  }
}
