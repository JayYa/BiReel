import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type AppConfig,
  type CookieSource,
  type PublicSettings,
  type SettingsUpdateInput,
  type SupportedBrowser,
} from '../shared/types.js';

const SUPPORTED_BROWSERS = new Set<SupportedBrowser>([
  'edge',
  'chrome',
  'firefox',
  'brave',
  'chromium',
  'opera',
  'vivaldi',
]);

export function resolveDefaultDataDir(): string {
  const override = process.env.BIREEL_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'BiReel');
  }
  return path.join(os.homedir(), '.config', 'BiReel');
}

export function resolveDefaultDownloadDir(): string {
  return path.join(os.homedir(), 'Downloads', 'BiReel');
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
      fileName: candidate.fileName.trim(),
      uploadedAt:
        typeof candidate.uploadedAt === 'string' && candidate.uploadedAt.trim().length > 0
          ? candidate.uploadedAt.trim()
          : new Date().toISOString(),
    };
  }
  return { mode: 'none' };
}

export class SettingsStore {
  readonly dataDir: string;
  readonly settingsFilePath: string;
  private readonly fallbackDownloadDir: string;
  private config: AppConfig;
  private loaded = false;

  constructor(options?: { dataDir?: string; defaultDownloadDir?: string }) {
    this.dataDir = options?.dataDir ? path.resolve(options.dataDir) : resolveDefaultDataDir();
    this.settingsFilePath = path.join(this.dataDir, 'settings.json');
    this.fallbackDownloadDir = options?.defaultDownloadDir
      ? path.resolve(options.defaultDownloadDir)
      : resolveDefaultDownloadDir();
    this.config = this.createDefaultConfig();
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

  async ensureLoaded(): Promise<AppConfig> {
    if (this.loaded) {
      return this.config;
    }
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
      next.cookieSource = sanitizeCookieSource(patch.cookieSource);
    }

    await this.persist(next);
    this.config = next;
    this.loaded = true;
    return this.getPublicSettings();
  }

  private async persist(config: AppConfig): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tempFile = `${this.settingsFilePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempFile, JSON.stringify(config, null, 2), 'utf8');
    await fs.rename(tempFile, this.settingsFilePath);
  }
}
