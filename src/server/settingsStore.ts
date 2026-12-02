import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  SUPPORTED_BROWSER_OPTIONS,
  type AppConfig,
  type CookieSource,
  type PublicSettings,
  type SettingsUpdateInput,
  type SupportedBrowser,
} from '../shared/types.js';
import { isErrnoCode } from './errno.js';
import { ensurePrivateDir, privateFileModes, type PrivateFileModes } from './filePermissions.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { atomicWriteText } from './atomicWrite.js';
import { SyncedCookiesStore } from './syncedCookies.js';
import type { Clock } from './clock.js';

function isSupportedBrowser(value: unknown): value is SupportedBrowser {
  return SUPPORTED_BROWSER_OPTIONS.some((item) => item.value === value);
}

function toRecord(input: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input));
}

function readRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? toRecord(input) : {};
}

export function isTranslationConfigured(config: AppConfig): boolean {
  return config.deepseek.apiKey.trim().length > 0;
}

export function resolveDefaultDataDir(host: HostPlatform = currentHostPlatform()): string {
  const override = host.env.BIREEL_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (host.platform === 'win32') {
    const appData = host.env.APPDATA?.trim() || path.join(host.homedir, 'AppData', 'Roaming');
    return path.join(appData, 'BiReel');
  }
  if (host.platform === 'darwin') {
    return path.join(host.homedir, 'Library', 'Application Support', 'BiReel');
  }
  return path.join(resolveXdgConfigHome(host), 'BiReel');
}

function resolveXdgConfigHome(host: HostPlatform): string {
  const configHome = host.env.XDG_CONFIG_HOME?.trim();
  if (configHome && path.isAbsolute(configHome)) {
    return configHome;
  }
  return path.join(host.homedir, '.config');
}

export function resolveDefaultDownloadDir(host: HostPlatform = currentHostPlatform()): string {
  const downloads =
    (host.platform === 'linux' ? readXdgDownloadDir(host) : undefined) ??
    path.join(host.homedir, 'Downloads');
  return path.join(downloads, 'BiReel');
}

function readXdgDownloadDir(host: HostPlatform): string | undefined {
  let content: string;
  try {
    content = readFileSync(path.join(resolveXdgConfigHome(host), 'user-dirs.dirs'), 'utf8');
  } catch {
    return undefined;
  }
  const match = /^[ \t]*XDG_DOWNLOAD_DIR="([^"]*)"[ \t]*$/m.exec(content);
  const value = match?.[1];
  if (!value) {
    return undefined;
  }
  if (value.startsWith('$HOME/')) {
    const relative = value.slice('$HOME/'.length);
    return relative ? path.join(host.homedir, relative) : undefined;
  }
  return path.isAbsolute(value) ? value : undefined;
}

export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****`;
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

function sanitizeCookieSource(input: unknown): CookieSource {
  if (!input || typeof input !== 'object') {
    return { mode: 'none' };
  }
  const candidate = toRecord(input);
  if (candidate.mode === 'extension') {
    return { mode: 'extension' };
  }
  if (candidate.mode === 'browser' && isSupportedBrowser(candidate.browser)) {
    return {
      mode: 'browser',
      browser: candidate.browser,
    };
  }
  return { mode: 'none' };
}

const RETIRED_UPLOADED_COOKIES_FILE = 'cookies.txt';

function isRetiredCookieSource(input: unknown): boolean {
  if (!input || typeof input !== 'object') {
    return false;
  }
  const candidate = toRecord(input);
  return (
    candidate.mode === 'file' ||
    (candidate.mode === 'browser' && !isSupportedBrowser(candidate.browser))
  );
}

export function validateCookieSourceInput(input: unknown): CookieSource {
  if (!input || typeof input !== 'object') {
    throw new Error('Cookie Source 配置格式无效');
  }
  const candidate = toRecord(input);
  if (candidate.mode === 'none') {
    return { mode: 'none' };
  }
  if (candidate.mode === 'extension') {
    return { mode: 'extension' };
  }
  if (candidate.mode === 'browser') {
    if (!isSupportedBrowser(candidate.browser)) {
      throw new Error('仅支持从 Firefox 读取 Cookies；Chromium 内核浏览器请改用扩展同步');
    }
    return {
      mode: 'browser',
      browser: candidate.browser,
    };
  }
  throw new Error('无效的 Cookie Source 模式，仅支持不使用、扩展同步或从 Firefox 读取');
}

function stringFields<K extends string>(input: unknown, keys: readonly K[]): Partial<Record<K, string>> | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const record = readRecord(input);
  const fields: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') fields[key] = value;
  }
  return fields;
}

export function settingsUpdateInputOf(body: unknown): SettingsUpdateInput {
  const raw = readRecord(body);
  const deepseek = stringFields(raw.deepseek, ['apiKey', 'baseUrl', 'model']);
  const binaries = stringFields(raw.binaries, ['ytDlpPath', 'ffmpegPath']);
  return {
    ...(typeof raw.defaultDownloadDir === 'string' ? { defaultDownloadDir: raw.defaultDownloadDir } : {}),
    ...(deepseek ? { deepseek } : {}),
    ...(binaries ? { binaries } : {}),
    ...(raw.cookieSource !== undefined ? { cookieSource: validateCookieSourceInput(raw.cookieSource) } : {}),
  };
}

export interface SettingsStoreOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  hostPlatform?: HostPlatform;
}

export class SettingsStore {
  readonly dataDir: string;
  readonly settingsFilePath: string;
  readonly syncedCookies: SyncedCookiesStore;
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
    await atomicWriteText(
      filePath,
      content,
      { clock: this.clock, mode: this.privateModes?.file },
    );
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
      deepseek: {
        apiKey: '',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        model: DEFAULT_DEEPSEEK_MODEL,
      },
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
        const parsed = readRecord(parsedJson);
        const storedDeepseek = readRecord(parsed.deepseek);
        const storedBinaries = readRecord(parsed.binaries);
        this.config = {
          version: 1,
          defaultDownloadDir:
            typeof parsed.defaultDownloadDir === 'string' && parsed.defaultDownloadDir.trim()
              ? parsed.defaultDownloadDir.trim()
              : this.fallbackDownloadDir,
          deepseek: {
            apiKey: typeof storedDeepseek.apiKey === 'string' ? storedDeepseek.apiKey : '',
            baseUrl:
              typeof storedDeepseek.baseUrl === 'string' && storedDeepseek.baseUrl.trim()
                ? storedDeepseek.baseUrl.trim()
                : DEFAULT_DEEPSEEK_BASE_URL,
            model:
              typeof storedDeepseek.model === 'string' && storedDeepseek.model.trim()
                ? storedDeepseek.model.trim()
                : DEFAULT_DEEPSEEK_MODEL,
          },
          binaries: {
            ytDlpPath:
              typeof storedBinaries.ytDlpPath === 'string' ? storedBinaries.ytDlpPath.trim() : '',
            ffmpegPath:
              typeof storedBinaries.ffmpegPath === 'string' ? storedBinaries.ffmpegPath.trim() : '',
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
        hasApiKey: isTranslationConfigured(cfg),
        apiKeyMasked: maskApiKey(cfg.deepseek.apiKey),
        baseUrl: cfg.deepseek.baseUrl,
        model: cfg.deepseek.model,
      },
      binaries: {
        ytDlpPath: cfg.binaries.ytDlpPath,
        ffmpegPath: cfg.binaries.ffmpegPath,
      },
      cookieSource: structuredClone(cfg.cookieSource),
      syncedCookies: await this.syncedCookies.status(),
      cookieMigrationNotice: cfg.cookieMigrationNotice,
    };
  }

  async update(patch: SettingsUpdateInput): Promise<PublicSettings> {
    return this.runExclusive(async () => {
      const current = await this.ensureLoaded();
      const next: AppConfig = structuredClone(current);

      if (typeof patch.defaultDownloadDir === 'string') {
        const trimmed = patch.defaultDownloadDir.trim();
        if (!trimmed) {
          throw new Error('默认下载路径不能为空');
        }
        next.defaultDownloadDir = trimmed;
      }

      if (patch.deepseek) {
        if (typeof patch.deepseek.apiKey === 'string') {
          next.deepseek.apiKey = patch.deepseek.apiKey.trim();
        }
        if (typeof patch.deepseek.baseUrl === 'string') {
          const trimmedUrl = patch.deepseek.baseUrl.trim();
          if (!trimmedUrl) {
            next.deepseek.baseUrl = DEFAULT_DEEPSEEK_BASE_URL;
          } else {
            let parsed: URL;
            try {
              parsed = new URL(trimmedUrl);
            } catch {
              throw new Error('DeepSeek Base URL 格式不正确，请填写有效的 http(s) 地址');
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              throw new Error('DeepSeek Base URL 仅支持 http:// 或 https:// 协议');
            }
            next.deepseek.baseUrl = trimmedUrl.replace(/\/+$/, '');
          }
        }
        if (typeof patch.deepseek.model === 'string') {
          const trimmedModel = patch.deepseek.model.trim();
          next.deepseek.model = trimmedModel || DEFAULT_DEEPSEEK_MODEL;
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
        next.cookieSource = validateCookieSourceInput(patch.cookieSource);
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
