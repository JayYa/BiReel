import type { HostEnv, HostPlatform } from './hostPlatform.js';

export interface FolderPickerPrompts {
  readonly zhHans: string;
  readonly zhHant: string;
  readonly en: string;
}

export const FOLDER_PICKER_PROMPTS: FolderPickerPrompts = {
  zhHans: '选择 BiReel 默认下载目录',
  zhHant: '選擇 BiReel 預設下載目錄',
  en: 'Select BiReel Default Download Folder',
};

const TRADITIONAL_CHINESE_REGIONS = new Set(['tw', 'hk', 'mo']);

function normalizeLocale(raw: string | undefined): string {
  if (!raw) return '';
  const stripped = raw
    .trim()
    .replace(/\.[^@]+/, '')
    .replace(/@.*/, '');
  if (!stripped) return '';
  const lower = stripped.toLowerCase();
  if (lower === 'c' || lower === 'posix') return '';
  return lower.replaceAll('_', '-');
}

export function resolveFolderPickerPrompt(locale: string | undefined): string {
  const normalized = normalizeLocale(locale);
  if (!normalized) return FOLDER_PICKER_PROMPTS.en;
  const subtags = normalized.split('-');
  if (subtags[0] !== 'zh') return FOLDER_PICKER_PROMPTS.en;
  if (subtags.includes('hans')) return FOLDER_PICKER_PROMPTS.zhHans;
  if (subtags.includes('hant') || subtags.some((tag) => TRADITIONAL_CHINESE_REGIONS.has(tag))) {
    return FOLDER_PICKER_PROMPTS.zhHant;
  }
  return FOLDER_PICKER_PROMPTS.zhHans;
}

function localeFromEnv(env: HostEnv): string | undefined {
  for (const key of ['LC_ALL', 'LC_MESSAGES', 'LANG'] as const) {
    const normalized = normalizeLocale(env[key]);
    if (normalized) return normalized;
  }
  return undefined;
}

export function resolveHostFolderPickerPrompt(host: Pick<HostPlatform, 'env' | 'locale'>): string {
  return resolveFolderPickerPrompt(localeFromEnv(host.env) ?? host.locale);
}
