import type { BilingualCue, SubtitleCue } from './pipeline.js';
import type { Clock } from '../clock.js';
import { isRecord } from '../../shared/guards.js';

export interface DeepSeekMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DeepSeekCompleteOptions {
  timeoutMs: number;
  signal: AbortSignal;
}

export interface DeepSeekPort {
  complete(messages: readonly DeepSeekMessage[], options: DeepSeekCompleteOptions): Promise<string>;
}

export class DeepSeekPortFailure extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'DeepSeekPortFailure';
    this.retryable = retryable;
  }
}

export interface TranslationProgress {
  completedCues: number;
  totalCues: number;
}

export interface TranslateSubtitleCuesParams {
  clock: Clock;
  cues: readonly SubtitleCue[];
  sourceLanguage: string;
  videoTitle: string;
  deepSeek: DeepSeekPort;
  signal: AbortSignal;
  onProgress: (progress: TranslationProgress) => void;
}

const BATCH_SIZE = 20;
const BATCH_CONCURRENCY = 3;
const CONTEXT_SIZE = 3;
const MAX_BATCH_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 600;
const REQUEST_TIMEOUT_MS = 45_000;

class MalformedReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedReplyError';
  }
}

function isRetryable(err: unknown): boolean {
  return err instanceof MalformedReplyError || (err instanceof DeepSeekPortFailure && err.retryable);
}

function createAbortError(message = '翻译任务已取消'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function sleepWithAbort(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      timer.cancel();
      reject(createAbortError());
    };
    const timer = clock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseBatchTranslationsJson(rawContent: string, expectedIndices: readonly number[]): Map<number, string> {
  let cleaned = rawContent.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const fenced = fenceMatch?.[1];
  if (fenced !== undefined) {
    cleaned = fenced.trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new MalformedReplyError('DeepSeek 返回的翻译结果不是合法 JSON（已自动重试），请重试翻译');
  }

  let items: unknown;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isRecord(parsed)) {
    items = parsed.translations ?? parsed.items ?? parsed.cues;
  }

  if (!Array.isArray(items)) {
    throw new MalformedReplyError('DeepSeek 返回的 JSON 缺少 translations 数组（已自动重试），请重试翻译');
  }

  const expectedSet = new Set(expectedIndices);
  const result = new Map<number, string>();

  for (const entry of items) {
    if (!isRecord(entry)) {
      continue;
    }
    const rawIdx = typeof entry.index === 'number' ? entry.index : Number(entry.index);
    const rawText = typeof entry.text === 'string' ? entry.text.trim() : '';

    if (!Number.isInteger(rawIdx) || !expectedSet.has(rawIdx)) {
      continue;
    }
    if (result.has(rawIdx)) {
      throw new MalformedReplyError(`DeepSeek 返回了重复的字幕编号 #${rawIdx}，无法安全对齐时间轴`);
    }
    if (!rawText) {
      throw new MalformedReplyError(`DeepSeek 返回的字幕编号 #${rawIdx} 译文为空`);
    }
    result.set(rawIdx, rawText);
  }

  const missingIndices = expectedIndices.filter((idx) => !result.has(idx));
  if (missingIndices.length > 0) {
    throw new MalformedReplyError(
      `DeepSeek 返回的字幕编号缺失（缺少 ${missingIndices.slice(0, 5).join(', ')}），时间轴对齐校验失败`,
    );
  }

  return result;
}

function buildTranslationMessages(params: {
  sourceLanguage: string;
  videoTitle: string;
  prevContext: readonly SubtitleCue[];
  targetCues: readonly SubtitleCue[];
  nextContext: readonly SubtitleCue[];
}): DeepSeekMessage[] {
  const systemPrompt = [
    '你是一名专业视频字幕翻译专家，负责将外语视频字幕翻译为自然、准确、简洁的简体中文。',
    '要求：',
    '1. 仅翻译 TARGET_CUES_JSON 中的条目，前后文上下文仅用于理解语境与代词指代，切勿输出上下文条目。',
    '2. 严格保持每条字幕的 index 编号与输入完全一一对应，不可合并、拆分、遗漏或重复任何编号。',
    '3. 译文需符合口语与字幕阅读习惯，保留专有名词与技术术语的准确性，不要添加额外解释。',
    '4. 音效或画面标注译成中文并保留括号形式，例如 [Music] 译为 [音乐]、[Applause] 译为 [掌声]、(laughs) 译为 （笑）。',
    '5. 纯人名、数字、URL、代码、♪、emoji 这类条目原样返回。',
    '6. Yeah.、So— 这类短条目直接翻译，不要求补充上下文，也不与相邻条目合并。',
    '7. 每条译文统一输出为一行，不要插入换行。',
    '8. 每条译文都不得返回空字符串；无需翻译时返回原文，译文与原文相同是合法的。',
    '9. 必须仅返回合法 JSON 对象，格式为：{"translations":[{"index":1,"text":"简体中文译文"}]}。',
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

export async function translateSubtitleCues(params: TranslateSubtitleCuesParams): Promise<BilingualCue[]> {
  const { cues, sourceLanguage, videoTitle, deepSeek, signal, onProgress } = params;
  if (cues.length === 0) {
    return [];
  }

  if (signal.aborted) {
    throw createAbortError();
  }

  interface BatchSpec {
    startIdx: number;
    endIdx: number;
    targetCues: SubtitleCue[];
    prevContext: SubtitleCue[];
    nextContext: SubtitleCue[];
  }

  const batches: BatchSpec[] = [];
  for (let startIdx = 0; startIdx < cues.length; startIdx += BATCH_SIZE) {
    const endIdx = Math.min(cues.length, startIdx + BATCH_SIZE);
    batches.push({
      startIdx,
      endIdx,
      targetCues: cues.slice(startIdx, endIdx),
      prevContext: cues.slice(Math.max(0, startIdx - CONTEXT_SIZE), startIdx),
      nextContext: cues.slice(endIdx, Math.min(cues.length, endIdx + CONTEXT_SIZE)),
    });
  }

  const internalAbortController = new AbortController();
  const onExternalAbort = () => internalAbortController.abort();
  signal.addEventListener('abort', onExternalAbort, { once: true });

  const translationsByIndex = new Map<number, string>();
  let completedCues = 0;
  let nextBatchIndex = 0;
  const failure: { error: Error | null } = { error: null };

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
    for (let attempt = 0; attempt <= MAX_BATCH_RETRIES; attempt += 1) {
      if (internalAbortController.signal.aborted) {
        throw createAbortError();
      }

      if (attempt > 0) {
        const delayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
        await sleepWithAbort(params.clock, delayMs, internalAbortController.signal);
      }

      try {
        const content = await deepSeek.complete(messages, {
          timeoutMs: REQUEST_TIMEOUT_MS,
          signal: internalAbortController.signal,
        });
        return parseBatchTranslationsJson(content, expectedIndices);
      } catch (err) {
        if (isAbortError(err) || internalAbortController.signal.aborted) {
          throw createAbortError();
        }

        lastError = err;
        if (!isRetryable(err) || attempt === MAX_BATCH_RETRIES) {
          throw err;
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('DeepSeek 翻译失败');
  };

  const worker = async (): Promise<void> => {
    while (!failure.error && !internalAbortController.signal.aborted) {
      const batch = batches[nextBatchIndex];
      if (batch === undefined) {
        return;
      }
      nextBatchIndex += 1;

      try {
        const batchTranslations = await translateSingleBatch(batch);
        if (internalAbortController.signal.aborted || failure.error) {
          return;
        }
        for (const [cueIndex, zhText] of batchTranslations.entries()) {
          translationsByIndex.set(cueIndex, zhText);
        }
        completedCues += batch.targetCues.length;
        onProgress({
          completedCues: Math.min(completedCues, cues.length),
          totalCues: cues.length,
        });
      } catch (err) {
        if (!failure.error) {
          failure.error = err instanceof Error ? err : new Error(String(err), { cause: err });
          internalAbortController.abort();
        }
        return;
      }
    }
  };

  try {
    const workerCount = Math.min(BATCH_CONCURRENCY, batches.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (signal.aborted) {
      throw createAbortError();
    }
    if (failure.error) {
      throw failure.error;
    }

    return cues.map((cue) => {
      const translation = translationsByIndex.get(cue.index);
      if (!translation) {
        throw new Error(`字幕编号 #${cue.index} 缺少译文，无法生成双语字幕`);
      }
      return {
        ...cue,
        translation,
      };
    });
  } finally {
    signal.removeEventListener('abort', onExternalAbort);
  }
}
