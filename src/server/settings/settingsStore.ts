import fs from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '../../shared/guards.js';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type AppConfig,
  type DeepSeekConfig,
  type PublicSettings,
  type SettingsUpdateInput,
  type SyncedCookiesStatus,
} from '../../shared/types.js';
import { atomicWriteText } from '../atomicWrite.js';
import type { Clock } from '../clock.js';
import { CodedError } from '../codedError.js';
import { isErrnoCode } from '../errno.js';
import { ensurePrivateDir, privateFileModes, type PrivateFileModes } from '../filePermissions.js';
import { currentHostPlatform, type HostPlatform } from '../hostPlatform.js';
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

const DEFAULT_DEEPSEEK_CONFIG: DeepSeekConfig = {
  apiKey: '',
  baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
  model: DEFAULT_DEEPSEEK_MODEL,
};

function loadDeepSeekConfig(stored: unknown): DeepSeekConfig {
  const config = resolveDeepSeekDraft(DEFAULT_DEEPSEEK_CONFIG, deepSeekDraftOf(stored));
  return deepSeekBaseUrlProblem(config.baseUrl) ? { ...config, baseUrl: DEFAULT_DEEPSEEK_BASE_URL } : config;
}

function recordOf(input: unknown): Record<string, unknown> {
  return isRecord(input) ? input : {};
}

function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****`;
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

class SettingsSaveError extends CodedError<'SETTINGS_SAVE_FAILED'> {
  constructor(message: string) {
    super('SETTINGS_SAVE_FAILED', message);
  }
}

function stringFields<K extends string>(input: unknown, keys: readonly K[]): Partial<Record<K, string>> | undefined {
  if (!isRecord(input)) return undefined;
  const fields: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string') fields[key] = value;
  }
  return fields;
}

function settingsUpdateInputOf(body: unknown): SettingsUpdateInput {
  const raw = recordOf(body);
  const deepseek = isRecord(raw.deepseek) ? deepSeekDraftOf(raw.deepseek) : undefined;
  const binaries = stringFields(raw.binaries, ['ytDlpPath', 'ffmpegPath']);
  return {
    ...(typeof raw.defaultDownloadDir === 'string' ? { defaultDownloadDir: raw.defaultDownloadDir } : {}),
    ...(deepseek ? { deepseek } : {}),
    ...(binaries ? { binaries } : {}),
    ...(raw.cookieSource !== undefined ? { cookieSource: validateCookieSourceInput(raw.cookieSource) } : {}),
  };
}

type DeepSeekTestDraft =
  | { ok: true; config: DeepSeekConfig }
  | { ok: false; message: string; model: string; baseUrl: string };

interface SettingsStoreOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostPlatform?: HostPlatform;
}

export class SettingsStore {
  readonly dataDir: string;
  readonly settingsFilePath: string;
  private readonly syncedCookies: SyncedCookiesStore;
  private readonly fallbackDownloadDir: string;
  private readonly privateModes: PrivateFileModes | null;
  private readonly clock: Clock;
  private config: AppConfig;
  private loaded = false;
  private loadPromise: Promise<AppConfig> | null = null;
  private mutationChain: Promise<void> = Promise.resolve();

  constructor(options?: SettingsStoreOptions) {
    const host = options?.hostPlatform ?? currentHostPlatform();
    this.dataDir = options?.dataDir ? path.resolve(options.dataDir) : resolveDefaultDataDir(host);
    this.settingsFilePath = path.join(this.dataDir, 'settings.json');
    this.fallbackDownloadDir = options?.defaultDownloadDir
      ? path.resolve(options.defaultDownloadDir)
      : resolveDefaultDownloadDir(host);
    this.privateModes = privateFileModes(host);
    this.clock = host.clock;
    this.syncedCookies = new SyncedCookiesStore({
      dataDir: this.dataDir,
      privateModes: this.privateModes,
      clock: this.clock,
    });
    this.config = this.createDefaultConfig();
  }

  async ensureDataDir(): Promise<void> {
    await ensurePrivateDir(this.dataDir, this.privateModes);
  }

  private async writePrivateText(filePath: string, content: string): Promise<void> {
    await this.ensureDataDir();
    await atomicWriteText(filePath, content, { mode: this.privateModes?.file });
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
      binaries: {
        ytDlpPath: '',
        ffmpegPath: '',
      },
      cookieSource: { mode: 'extension' },
      cookieMigrationNotice: false,
    };
  }

  async ensureLoaded(): Promise<AppConfig> {
    if (this.loaded) {
      return this.config;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.loadPromise = (async () => {
      try {
        const raw = await fs.readFile(this.settingsFilePath, 'utf8');
        const parsedJson: unknown = JSON.parse(raw);
        const parsed = recordOf(parsedJson);
        const storedBinaries = recordOf(parsed.binaries);
        this.config = {
          version: 1,
          defaultDownloadDir:
            typeof parsed.defaultDownloadDir === 'string' && parsed.defaultDownloadDir.trim()
              ? parsed.defaultDownloadDir.trim()
              : this.fallbackDownloadDir,
          deepseek: loadDeepSeekConfig(parsed.deepseek),
          binaries: {
            ytDlpPath: typeof storedBinaries.ytDlpPath === 'string' ? storedBinaries.ytDlpPath.trim() : '',
            ffmpegPath: typeof storedBinaries.ffmpegPath === 'string' ? storedBinaries.ffmpegPath.trim() : '',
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
        if (!isErrnoCode(err, 'ENOENT')) {
          throw err;
        }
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
    const cfg = await this.ensureLoaded();
    return structuredClone(cfg);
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
      binaries: {
        ytDlpPath: cfg.binaries.ytDlpPath,
        ffmpegPath: cfg.binaries.ffmpegPath,
      },
      cookieSource: structuredClone(cfg.cookieSource),
      syncedCookies: await this.syncedCookies.status(),
      cookieMigrationNotice: cfg.cookieMigrationNotice,
    };
  }

  async receiveSyncedCookiesPush(origin: string | undefined, body: unknown): Promise<SyncedCookiesStatus> {
    return this.syncedCookies.receivePush(origin, body);
  }

  async resolveDeepSeekTestDraft(input: unknown): Promise<DeepSeekTestDraft> {
    const saved = (await this.ensureLoaded()).deepseek;
    const config = resolveDeepSeekDraft(saved, deepSeekDraftOf(input));
    const { apiKey, model, baseUrl } = config;
    const message = apiKey ? deepSeekBaseUrlProblem(baseUrl) : '请先填写或保存 DeepSeek API Key 后再进行连通性测试';
    return message ? { ok: false, message, model, baseUrl } : { ok: true, config };
  }

  async resolveYtDlpSettings(input?: unknown) {
    const raw = recordOf(input);
    const draftSource = raw.cookieSource !== undefined ? validateCookieSourceInput(raw.cookieSource) : undefined;
    const draftPath = typeof raw.ytDlpPath === 'string' ? raw.ytDlpPath.trim() : '';
    const [saved, syncedCookiesFile] = await Promise.all([this.ensureLoaded(), this.syncedCookies.fileIfSynced()]);
    return {
      cookieSource: draftSource ?? structuredClone(saved.cookieSource),
      syncedCookiesFile,
      ytDlpPath: draftPath || saved.binaries.ytDlpPath,
      ffmpegPath: saved.binaries.ffmpegPath,
    };
  }

  async update(input: unknown): Promise<PublicSettings> {
    const patch = settingsUpdateInputOf(input);
    return this.runExclusive(async () => {
      const current = await this.ensureLoaded();
      const next: AppConfig = structuredClone(current);

      if (typeof patch.defaultDownloadDir === 'string') {
        const trimmed = patch.defaultDownloadDir.trim();
        if (!trimmed) {
          throw new SettingsSaveError('默认下载路径不能为空');
        }
        next.defaultDownloadDir = trimmed;
      }

      if (patch.deepseek) {
        next.deepseek = resolveDeepSeekDraft(next.deepseek, patch.deepseek);
        const baseUrlProblem = deepSeekBaseUrlProblem(next.deepseek.baseUrl);
        if (baseUrlProblem) {
          throw new SettingsSaveError(baseUrlProblem);
        }
      }

      if (patch.binaries) {
        if (typeof patch.binaries.ytDlpPath === 'string') {
          next.binaries.ytDlpPath = patch.binaries.ytDlpPath.trim();
        }
        if (typeof patch.binaries.ffmpegPath === 'string') {
          next.binaries.ffmpegPath = patch.binaries.ffmpegPath.trim();
        }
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
    await this.writePrivateText(this.settingsFilePath, JSON.stringify(config, null, 2));
  }
}
