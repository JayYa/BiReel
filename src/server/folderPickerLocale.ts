import type { HostEnv, HostPlatform } from './hostPlatform.js';

export interface FolderPickerDialogLabels {
  readonly title: string;
  readonly okButtonLabel: string;
  readonly fileNameLabel: string;
}

export interface FolderPickerLabelsByLocale {
  readonly zhHans: FolderPickerDialogLabels;
  readonly zhHant: FolderPickerDialogLabels;
  readonly en: FolderPickerDialogLabels;
}

export const FOLDER_PICKER_LABELS: FolderPickerLabelsByLocale = {
  zhHans: {
    title: '选择 BiReel 默认下载目录',
    okButtonLabel: '选择文件夹',
    fileNameLabel: '文件夹:',
  },
  zhHant: {
    title: '選擇 BiReel 預設下載目錄',
    okButtonLabel: '選擇資料夾',
    fileNameLabel: '資料夾:',
  },
  en: {
    title: 'Select BiReel Default Download Folder',
    okButtonLabel: 'Select Folder',
    fileNameLabel: 'Folder:',
  },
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
  if (!normalized) return FOLDER_PICKER_LABELS.en.title;
  const subtags = normalized.split('-');
  if (subtags[0] !== 'zh') return FOLDER_PICKER_LABELS.en.title;
  if (subtags.includes('hans')) return FOLDER_PICKER_LABELS.zhHans.title;
  if (subtags.includes('hant') || subtags.some((tag) => TRADITIONAL_CHINESE_REGIONS.has(tag))) {
    return FOLDER_PICKER_LABELS.zhHant.title;
  }
  return FOLDER_PICKER_LABELS.zhHans.title;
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
