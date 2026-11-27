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
import { sanitizeCookieFileName, validateCookiesTxtContent } from './cookies.js';
import { ensurePrivateDir, privateFileModes, type PrivateFileModes } from './filePermissions.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { atomicWriteText } from './mediaFiles.js';

const SUPPORTED_BROWSERS = new Set<SupportedBrowser>(
  SUPPORTED_BROWSER_OPTIONS.map((item) => item.value),
);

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

/** `$XDG_CONFIG_HOME`, or `~/.config` when it is unset or not absolute (per the XDG Base Directory spec). */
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

/**
 * Reads `XDG_DOWNLOAD_DIR` from `user-dirs.dirs` (format per xdg-user-dirs: a quoted value that
 * is either `$HOME/...` or an absolute path). Returns `undefined` when missing or malformed.
 */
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
  const candidate = input as Record<string, unknown>;
  if (candidate.mode === 'browser' && typeof candidate.browser === 'string') {
    if (SUPPORTED_BROWSERS.has(candidate.browser as SupportedBrowser)) {
      return {
        mode: 'browser',
        browser: candidate.browser as SupportedBrowser,
      };
    }
  }
  if (
    candidate.mode === 'file' &&
    typeof candidate.fileName === 'string' &&
    candidate.fileName.trim().length > 0
  ) {
    return {
      mode: 'file',
      fileName: sanitizeCookieFileName(candidate.fileName),
      uploadedAt:
        typeof candidate.uploadedAt === 'string' && candidate.uploadedAt.trim().length > 0
          ? candidate.uploadedAt.trim()
          : new Date().toISOString(),
    };
  }
  return { mode: 'none' };
}

export function validateCookieSourceInput(input: unknown): CookieSource {
  if (!input || typeof input !== 'object') {
    throw new Error('Cookie Source 配置格式无效');
  }
  const candidate = input as Record<string, unknown>;
  if (candidate.mode === 'none') {
    return { mode: 'none' };
  }
  if (candidate.mode === 'browser') {
    if (
      typeof candidate.browser !== 'string' ||
      !SUPPORTED_BROWSERS.has(candidate.browser as SupportedBrowser)
    ) {
      throw new Error('不支持的浏览器类型，请从预设浏览器列表中选择');
    }
    return {
      mode: 'browser',
      browser: candidate.browser as SupportedBrowser,
    };
  }
  if (candidate.mode === 'file') {
    return {
      mode: 'file',
      fileName: sanitizeCookieFileName(
        typeof candidate.fileName === 'string' ? candidate.fileName : undefined,
      ),
      uploadedAt:
        typeof candidate.uploadedAt === 'string' && candidate.uploadedAt.trim().length > 0
          ? candidate.uploadedAt.trim()
          : new Date().toISOString(),
    };
  }
  throw new Error('无效的 Cookie Source 模式，仅支持不使用、从本机浏览器读取或上传 cookies.txt');
}

export interface SettingsStoreOptions {
  dataDir?: string;
  defaultDownloadDir?: string;
  /** Host platform information used to resolve default directories; defaults to the current process. */
  hostPlatform?: HostPlatform;
}

export class SettingsStore {
  readonly dataDir: string;
  readonly settingsFilePath: string;
  private readonly fallbackDownloadDir: string;
  private readonly privateModes: PrivateFileModes | null;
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
    this.config = this.createDefaultConfig();
  }

  /**
   * Creates the data directory and, on POSIX, restricts it to the current user (0700),
   * tightening an existing directory with looser permissions.
   */
  async ensureDataDir(): Promise<void> {
    await ensurePrivateDir(this.dataDir, this.privateModes);
  }

  private async writePrivateText(filePath: string, content: string): Promise<void> {
    await this.ensureDataDir();
    await atomicWriteText(
      filePath,
      content,
      this.privateModes ? { mode: this.privateModes.file } : {},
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
      cookieSource: { mode: 'none' },
    };
  }

  getCookiesFilePath(): string {
    return path.join(this.dataDir, 'cookies.txt');
  }

  async hasUploadedCookiesFile(): Promise<boolean> {
    try {
      await fs.access(this.getCookiesFilePath());
      return true;
    } catch {
      return false;
    }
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
        const parsed = JSON.parse(raw) as Partial<AppConfig>;
        this.config = {
          version: 1,
          defaultDownloadDir:
            typeof parsed.defaultDownloadDir === 'string' && parsed.defaultDownloadDir.trim()
              ? parsed.defaultDownloadDir.trim()
              : this.fallbackDownloadDir,
          deepseek: {
            apiKey: typeof parsed.deepseek?.apiKey === 'string' ? parsed.deepseek.apiKey : '',
            baseUrl:
              typeof parsed.deepseek?.baseUrl === 'string' && parsed.deepseek.baseUrl.trim()
                ? parsed.deepseek.baseUrl.trim()
                : DEFAULT_DEEPSEEK_BASE_URL,
            model:
              typeof parsed.deepseek?.model === 'string' && parsed.deepseek.model.trim()
                ? parsed.deepseek.model.trim()
                : DEFAULT_DEEPSEEK_MODEL,
          },
          binaries: {
            ytDlpPath:
              typeof parsed.binaries?.ytDlpPath === 'string' ? parsed.binaries.ytDlpPath.trim() : '',
            ffmpegPath:
              typeof parsed.binaries?.ffmpegPath === 'string' ? parsed.binaries.ffmpegPath.trim() : '',
          },
          cookieSource: sanitizeCookieSource(parsed.cookieSource),
        };
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        if (code !== 'ENOENT') {
          throw err;
        }
        this.config = this.createDefaultConfig();
      }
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
      binaries: {
        ytDlpPath: cfg.binaries.ytDlpPath,
        ffmpegPath: cfg.binaries.ffmpegPath,
      },
      cookieSource: structuredClone(cfg.cookieSource),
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
        const validated = validateCookieSourceInput(patch.cookieSource);
        if (validated.mode === 'file') {
          const exists = await this.hasUploadedCookiesFile();
          if (!exists) {
            throw new Error('尚未上传 cookies.txt 文件，请先上传后再启用文件模式');
          }
          next.cookieSource =
            current.cookieSource.mode === 'file' ? structuredClone(current.cookieSource) : validated;
        } else {
          next.cookieSource = validated;
        }
      }

      await this.persist(next);
      this.config = next;
      this.loaded = true;
      return this.getPublicSettings();
    });
  }

  async saveUploadedCookies(
    fileName: string | undefined,
    content: string,
  ): Promise<PublicSettings> {
    const validation = validateCookiesTxtContent(content);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    return this.runExclusive(async () => {
      const current = await this.ensureLoaded();
      const safeFileName = sanitizeCookieFileName(fileName);
      const cookiesPath = this.getCookiesFilePath();

      await this.writePrivateText(cookiesPath, content);

      const next: AppConfig = structuredClone(current);
      next.cookieSource = {
        mode: 'file',
        fileName: safeFileName,
        uploadedAt: new Date().toISOString(),
      };
      await this.persist(next);
      this.config = next;
      this.loaded = true;
      return this.getPublicSettings();
    });
  }

  async clearUploadedCookies(): Promise<PublicSettings> {
    return this.runExclusive(async () => {
      const current = await this.ensureLoaded();
      await fs.rm(this.getCookiesFilePath(), { force: true });

      const next: AppConfig = structuredClone(current);
      if (next.cookieSource.mode === 'file') {
        next.cookieSource = { mode: 'none' };
        await this.persist(next);
        this.config = next;
        this.loaded = true;
      }
      return this.getPublicSettings();
    });
  }

  private async persist(config: AppConfig): Promise<void> {
    await this.writePrivateText(this.settingsFilePath, JSON.stringify(config, null, 2));
  }
}
