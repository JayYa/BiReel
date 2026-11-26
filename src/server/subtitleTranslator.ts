import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type DeepSeekConfig,
} from '../shared/types.js';
import { normalizeDeepSeekCompletionsUrl, postDeepSeekJson } from './deepseek.js';
import type { BilingualCue, SubtitleCue } from './subtitlePipeline.js';

export interface TranslationPipelineOptions {
  batchSize?: number;
  batchConcurrency?: number;
  contextSize?: number;
  maxBatchRetries?: number;
  retryBaseDelayMs?: number;
  requestTimeoutMs?: number;
}

export interface TranslateSubtitleCuesParams extends TranslationPipelineOptions {
  cues: readonly SubtitleCue[];
  sourceLanguage: string;
  videoTitle?: string;
  config: DeepSeekConfig;
  signal?: AbortSignal;
  onProgress?: (progress: { completedCues: number; totalCues: number }) => void;
}

const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_BATCH_CONCURRENCY = 3;
const DEFAULT_CONTEXT_SIZE = 3;
const DEFAULT_MAX_BATCH_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 600;
const DEFAULT_REQUEST_TIMEOUT_MS = 45_000;

class DeepSeekTranslationError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'DeepSeekTranslationError';
    this.retryable = retryable;
  }
}

function createAbortError(message = '翻译任务已取消'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractRemoteErrorMessage(body: unknown): string {
  if (!body || typeof body !== 'object') {
    return '';
  }
  const record = body as Record<string, unknown>;
  if (record.error && typeof record.error === 'object') {
    const errObj = record.error as Record<string, unknown>;
    if (typeof errObj.message === 'string') {
      return errObj.message.trim();
    }
  }
  if (typeof record.message === 'string') {
    return record.message.trim();
  }
  return '';
}

function classifyHttpStatusError(status: number, body: unknown, model: string): DeepSeekTranslationError {
  const detail = extractRemoteErrorMessage(body);
  const suffix = detail ? `（${detail}）` : '';

  if (status === 401 || status === 403) {
    return new DeepSeekTranslationError(
      `DeepSeek 认证失败（HTTP ${status}）：请前往「设置」页检查 DeepSeek API Key 是否正确${suffix}`,
      false,
    );
  }
  if (status === 402) {
    return new DeepSeekTranslationError(
      `DeepSeek 账户余额不足（HTTP 402）：请充值后重试翻译${suffix}`,
      false,
    );
  }
  if (status === 404) {
    return new DeepSeekTranslationError(
      `DeepSeek 接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」${suffix}`,
      false,
    );
  }
  if (status === 400) {
    return new DeepSeekTranslationError(
      `DeepSeek 请求参数被拒绝（HTTP 400）${suffix}`,
      false,
    );
  }
  if (status === 429) {
    return new DeepSeekTranslationError(
      `DeepSeek 接口触发限流（HTTP 429），已自动重试仍失败，请稍后重试翻译${suffix}`,
      true,
    );
  }
  if (status === 408 || status >= 500) {
    return new DeepSeekTranslationError(
      `DeepSeek 服务暂时异常（HTTP ${status}），已自动重试仍失败${suffix}`,
      true,
    );
  }

  return new DeepSeekTranslationError(
    `DeepSeek 接口返回异常状态（HTTP ${status}）${suffix}`,
    status === 0,
  );
}

function extractAssistantContent(body: unknown): string {
  if (!body || typeof body !== 'object') {
    throw new DeepSeekTranslationError('DeepSeek 返回了空的响应体，无法解析翻译结果', true);
  }
  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new DeepSeekTranslationError('DeepSeek 响应缺少 choices 字段，无法解析翻译结果', true);
  }
  const first = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = first?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new DeepSeekTranslationError('DeepSeek 返回的翻译文本为空', true);
  }
  return content.trim();
}

function parseBatchTranslationsJson(
  rawContent: string,
  expectedIndices: readonly number[],
): Map<number, string> {
  let cleaned = rawContent.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1]!.trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new DeepSeekTranslationError(
      'DeepSeek 返回的翻译结果不是合法 JSON（已自动重试），请重试翻译',
      true,
    );
  }

  let items: unknown;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    items = obj.translations ?? obj.items ?? obj.cues;
  }

  if (!Array.isArray(items)) {
    throw new DeepSeekTranslationError(
      'DeepSeek 返回的 JSON 缺少 translations 数组（已自动重试），请重试翻译',
      true,
    );
  }

  const expectedSet = new Set(expectedIndices);
  const result = new Map<number, string>();

  for (const entry of items) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const rawIdx = typeof record.index === 'number' ? record.index : Number(record.index);
    const rawText = typeof record.text === 'string' ? record.text.trim() : '';

    if (!Number.isInteger(rawIdx) || !expectedSet.has(rawIdx)) {
      continue;
    }
    if (result.has(rawIdx)) {
      throw new DeepSeekTranslationError(
        `DeepSeek 返回了重复的字幕编号 #${rawIdx}，无法安全对齐时间轴`,
        true,
      );
    }
    if (!rawText) {
      throw new DeepSeekTranslationError(
        `DeepSeek 返回的字幕编号 #${rawIdx} 译文为空`,
        true,
      );
    }
    result.set(rawIdx, rawText);
  }

  const missingIndices = expectedIndices.filter((idx) => !result.has(idx));
  if (missingIndices.length > 0) {
    throw new DeepSeekTranslationError(
      `DeepSeek 返回的字幕编号缺失（缺少 ${missingIndices.slice(0, 5).join(', ')}），时间轴对齐校验失败`,
      true,
    );
  }

  return result;
}

function buildTranslationMessages(params: {
  sourceLanguage: string;
  videoTitle?: string;
  prevContext: readonly SubtitleCue[];
  targetCues: readonly SubtitleCue[];
  nextContext: readonly SubtitleCue[];
}): Array<{ role: 'system' | 'user'; content: string }> {
  const systemPrompt = [
    '你是一名专业视频字幕翻译专家，负责将外语视频字幕翻译为自然、准确、简洁的简体中文。',
    '要求：',
    '1. 仅翻译 TARGET_CUES_JSON 中的条目，前后文上下文仅用于理解语境与代词指代，切勿输出上下文条目。',
    '2. 严格保持每条字幕的 index 编号与输入完全一一对应，不可合并、拆分、遗漏或重复任何编号。',
    '3. 译文需符合口语与字幕阅读习惯，保留专有名词与技术术语的准确性，不要添加额外解释。',
    '4. 必须仅返回合法 JSON 对象，格式为：{"translations":[{"index":1,"text":"简体中文译文"}]}。',
  ].join('\n');

  const sections: string[] = [];
  if (params.videoTitle) {
    sections.push(`视频标题：${params.videoTitle}`);
  }
  sections.push(`源字幕语言：${params.sourceLanguage}`);

  if (params.prevContext.length > 0) {
    sections.push(
      '前文参考上下文（仅供语境理解，不要翻译输出）：\n' +
        params.prevContext.map((c) => `[${c.index}] ${c.text.replace(/\n+/g, ' ')}`).join('\n'),
    );
  }

  if (params.nextContext.length > 0) {
    sections.push(
      '后文参考上下文（仅供语境理解，不要翻译输出）：\n' +
        params.nextContext.map((c) => `[${c.index}] ${c.text.replace(/\n+/g, ' ')}`).join('\n'),
    );
  }

  const targetPayload = params.targetCues.map((c) => ({
    index: c.index,
    text: c.text,
  }));
  sections.push(`TARGET_CUES_JSON:\n${JSON.stringify(targetPayload)}`);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

export async function translateSubtitleCues(
  params: TranslateSubtitleCuesParams,
): Promise<BilingualCue[]> {
  const { cues, sourceLanguage, videoTitle, config, signal, onProgress } = params;
  if (cues.length === 0) {
    return [];
  }

  if (signal?.aborted) {
    throw createAbortError();
  }

  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    throw new DeepSeekTranslationError(
      '尚未配置 DeepSeek API Key，请先前往「设置」页填写并保存 DeepSeek API Key。',
      false,
    );
  }

  const baseUrl = (config.baseUrl.trim() || DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, '');
  const model = config.model.trim() || DEFAULT_DEEPSEEK_MODEL;
  const endpointUrl = normalizeDeepSeekCompletionsUrl(baseUrl);

  const batchSize = Math.max(1, params.batchSize ?? DEFAULT_BATCH_SIZE);
  const batchConcurrency = Math.max(1, params.batchConcurrency ?? DEFAULT_BATCH_CONCURRENCY);
  const contextSize = Math.max(0, params.contextSize ?? DEFAULT_CONTEXT_SIZE);
  const maxBatchRetries = Math.max(0, params.maxBatchRetries ?? DEFAULT_MAX_BATCH_RETRIES);
  const retryBaseDelayMs = Math.max(0, params.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  const requestTimeoutMs = Math.max(500, params.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);

  interface BatchSpec {
    startIdx: number;
    endIdx: number;
    targetCues: SubtitleCue[];
    prevContext: SubtitleCue[];
    nextContext: SubtitleCue[];
  }

  const batches: BatchSpec[] = [];
  for (let startIdx = 0; startIdx < cues.length; startIdx += batchSize) {
    const endIdx = Math.min(cues.length, startIdx + batchSize);
    batches.push({
      startIdx,
      endIdx,
      targetCues: cues.slice(startIdx, endIdx),
      prevContext: contextSize > 0 ? cues.slice(Math.max(0, startIdx - contextSize), startIdx) : [],
      nextContext:
        contextSize > 0 ? cues.slice(endIdx, Math.min(cues.length, endIdx + contextSize)) : [],
    });
  }

  const internalAbortController = new AbortController();
  const onExternalAbort = () => internalAbortController.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const translationsByIndex = new Map<number, string>();
  let completedCues = 0;
  let nextBatchIndex = 0;
  let fatalError: unknown = null;

  const translateSingleBatch = async (batch: BatchSpec): Promise<Map<number, string>> => {
    const expectedIndices = batch.targetCues.map((c) => c.index);
    const messages = buildTranslationMessages({
      sourceLanguage,
      videoTitle,
      prevContext: batch.prevContext,
      targetCues: batch.targetCues,
      nextContext: batch.nextContext,
    });

    let lastError: unknown;
    for (let attempt = 0; attempt <= maxBatchRetries; attempt += 1) {
      if (internalAbortController.signal.aborted) {
        throw createAbortError();
      }

      if (attempt > 0) {
        const delayMs = retryBaseDelayMs * Math.pow(2, attempt - 1);
        await sleepWithAbort(delayMs, internalAbortController.signal);
      }

      try {
        const response = await postDeepSeekJson({
          url: endpointUrl,
          apiKey,
          timeoutMs: requestTimeoutMs,
          signal: internalAbortController.signal,
          payload: {
            model,
            messages,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            thinking: { type: 'disabled' },
          },
        });

        if (response.status < 200 || response.status >= 300) {
          throw classifyHttpStatusError(response.status, response.body, model);
        }

        const content = extractAssistantContent(response.body);
        return parseBatchTranslationsJson(content, expectedIndices);
      } catch (err) {
        if (isAbortError(err) || internalAbortController.signal.aborted) {
          throw createAbortError();
        }

        if (err instanceof DeepSeekTranslationError) {
          lastError = err;
          if (!err.retryable || attempt === maxBatchRetries) {
            throw err;
          }
          continue;
        }

        const rawMsg = err instanceof Error ? err.message : String(err);
        const isTimeout =
          (err instanceof Error && err.name === 'TimeoutError') ||
          rawMsg.toLowerCase().includes('timeout');
        const wrapped = new DeepSeekTranslationError(
          isTimeout
            ? 'DeepSeek 翻译请求超时（已自动重试），请检查网络连接后重试翻译'
            : `DeepSeek 网络请求失败：${rawMsg}`,
          true,
        );
        lastError = wrapped;
        if (attempt === maxBatchRetries) {
          throw wrapped;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('DeepSeek 翻译失败');
  };

  const worker = async (): Promise<void> => {
    while (!fatalError && !internalAbortController.signal.aborted) {
      const currentIdx = nextBatchIndex;
      if (currentIdx >= batches.length) {
        return;
      }
      nextBatchIndex += 1;
      const batch = batches[currentIdx]!;

      try {
        const batchTranslations = await translateSingleBatch(batch);
        if (internalAbortController.signal.aborted || fatalError) {
          return;
        }
        for (const [cueIndex, zhText] of batchTranslations.entries()) {
          translationsByIndex.set(cueIndex, zhText);
        }
        completedCues += batch.targetCues.length;
        onProgress?.({
          completedCues: Math.min(completedCues, cues.length),
          totalCues: cues.length,
        });
      } catch (err) {
        if (!fatalError) {
          fatalError = err;
          internalAbortController.abort();
        }
        return;
      }
    }
  };

  try {
    const workerCount = Math.min(batchConcurrency, batches.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (signal?.aborted) {
      throw createAbortError();
    }
    if (fatalError) {
      throw fatalError;
    }

    return cues.map((cue) => {
      const translation = translationsByIndex.get(cue.index);
      if (!translation) {
        throw new DeepSeekTranslationError(
          `字幕编号 #${cue.index} 缺少译文，无法生成双语字幕`,
          false,
        );
      }
      return {
        ...cue,
        translation,
      };
    });
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
