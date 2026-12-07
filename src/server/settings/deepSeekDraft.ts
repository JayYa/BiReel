import { isRecord } from '../../shared/guards.js';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type AppConfig,
  type DeepSeekConfig,
  type DeepSeekDraft,
} from '../../shared/types.js';

export function isTranslationConfigured(config: Pick<AppConfig, 'deepseek'>): boolean {
  return config.deepseek.apiKey.trim().length > 0;
}

export function deepSeekDraftOf(input: unknown): Partial<DeepSeekDraft> {
  const record = isRecord(input) ? input : {};
  const draft: Partial<DeepSeekDraft> = {};
  if (typeof record.apiKey === 'string') draft.apiKey = record.apiKey;
  if (typeof record.baseUrl === 'string') draft.baseUrl = record.baseUrl;
  if (typeof record.model === 'string') draft.model = record.model;
  if (record.clearApiKey === true) draft.clearApiKey = true;
  return draft;
}

function resolveApiKey(saved: string, draft: Partial<DeepSeekDraft>): string {
  const typed = draft.apiKey?.trim() ?? '';
  if (typed) return typed;
  return draft.clearApiKey ? '' : saved.trim();
}

function resolveBaseUrl(saved: string, draft: string | undefined): string {
  const trimmed = (draft ?? saved).trim();
  if (!trimmed) {
    return DEFAULT_DEEPSEEK_BASE_URL;
  }
  return trimmed.replace(/\/+$/, '') || trimmed;
}

function resolveModel(saved: string, draft: string | undefined): string {
  return (draft ?? saved).trim() || DEFAULT_DEEPSEEK_MODEL;
}

export function resolveDeepSeekDraft(saved: DeepSeekConfig, draft: Partial<DeepSeekDraft>): DeepSeekConfig {
  return {
    apiKey: resolveApiKey(saved.apiKey, draft),
    baseUrl: resolveBaseUrl(saved.baseUrl, draft.baseUrl),
    model: resolveModel(saved.model, draft.model),
  };
}

export function deepSeekBaseUrlProblem(baseUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return 'DeepSeek Base URL 格式不正确，请填写有效的 http(s) 地址';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'DeepSeek Base URL 仅支持 http:// 或 https:// 协议';
  }
  return null;
}
