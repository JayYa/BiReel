import type { BilingualCue, SubtitleCue } from './pipeline.js';
import type { Clock } from '../clock.js';
import { isRecord } from '../../shared/guards.js';
import type { DeepSeekMessage, DeepSeekPort } from './deepSeekPort.js';
import {
  MalformedReplyError,
  completeWithRetry,
  createAbortError,
  parseJsonReply,
  withForwardedAbort,
} from './deepSeekRequest.js';

export interface TranslationProgress {
  phase: 'preAnalyzing' | 'translating';
  completedCues: number;
  totalCues: number;
}

export interface TranslateSubtitleCuesParams {
  clock: Clock;
  cues: readonly SubtitleCue[];
  sourceLanguage: string;
  videoTitle: string;
  videoSummary: string;
  deepSeek: DeepSeekPort;
  signal: AbortSignal;
  onProgress: (progress: TranslationProgress) => void;
}

const BATCH_SIZE = 30;
const BATCH_CONCURRENCY = 3;
const CONTEXT_SIZE = 3;
const REQUEST_TIMEOUT_MS = 45_000;

function isPunctuationOnly(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  return compact.length > 0 && /^[\p{P}]+$/u.test(compact);
}

function hasPunctuationOnlyLine(text: string): boolean {
  return text.split(/\r?\n/).some((line) => isPunctuationOnly(line));
}

function parseBatchTranslationsJson(rawContent: string, targetCues: readonly SubtitleCue[]): Map<number, string> {
  const parsed = parseJsonReply(rawContent, 'DeepSeek 返回的翻译结果不是合法 JSON（已自动重试），请重试翻译');

  let items: unknown;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (isRecord(parsed)) {
    items = parsed.translations ?? parsed.items ?? parsed.cues;
  }

  if (!Array.isArray(items)) {
    throw new MalformedReplyError('DeepSeek 返回的 JSON 缺少 translations 数组（已自动重试），请重试翻译');
  }

  const expectedCues = new Map(targetCues.map((cue) => [cue.index, cue]));
  const result = new Map<number, string>();

  for (const entry of items) {
    if (!isRecord(entry)) {
      continue;
    }
    const rawIdx = typeof entry.index === 'number' ? entry.index : Number(entry.index);
    const rawText = typeof entry.text === 'string' ? entry.text.trim() : '';

    if (!Number.isInteger(rawIdx)) {
      continue;
    }
    const sourceCue = expectedCues.get(rawIdx);
    if (!sourceCue) {
      continue;
    }
    if (result.has(rawIdx)) {
      throw new MalformedReplyError(`DeepSeek 返回了重复的字幕编号 #${rawIdx}，无法安全对齐时间轴`);
    }
    if (!rawText) {
      throw new MalformedReplyError(`DeepSeek 返回的字幕编号 #${rawIdx} 译文为空`);
    }
    if (hasPunctuationOnlyLine(rawText) && !isPunctuationOnly(sourceCue.text)) {
      throw new MalformedReplyError(`DeepSeek 返回的字幕编号 #${rawIdx} 译文仅含标点符号`);
    }
    result.set(rawIdx, rawText);
  }

  const missingIndices = targetCues.map((cue) => cue.index).filter((idx) => !result.has(idx));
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
  videoSummary: string;
  prevContext: readonly SubtitleCue[];
  targetCues: readonly SubtitleCue[];
  nextContext: readonly SubtitleCue[];
}): DeepSeekMessage[] {
  const systemPrompt = [
    '你是一名专业视频字幕翻译专家，负责将外语视频字幕翻译为自然、准确、简洁的简体中文。',
    '要求：',
    '1. 仅翻译 TARGET_CUES_JSON 中的条目，前后文上下文仅用于理解语境与代词指代，切勿输出上下文条目。',
    '2. 严格保持每条字幕的 index 编号与输入完全一一对应，不可合并、拆分、遗漏或重复任何编号；严禁把前一条或后一条的内容提前或重复翻译到当前条目中。遇到跨条目的长句或倒装从句（如英文定语从句），请按时间轴自然拆分成对应各条目的中文分句，绝不可在前一条译完后让当前条目只留标点符号。',
    '3. 译文需符合地道中文口语与字幕阅读习惯，避免生硬直译和不必要的英文夹杂（如 literally 应意译而非保留英文）；遵循视频摘要中的术语统一译法，修正自动字幕中明显的语音识别同音错词，不要添加额外解释。',
    '4. 音效或画面标注译成中文并保留括号形式，例如 [Music] 译为 [音乐]、[Applause] 译为 [掌声]、(laughs) 译为 （笑）。',
    '5. 纯人名、数字、URL、代码、♪、emoji 这类条目原样返回。',
    '6. Yeah.、So— 这类短条目直接翻译，不要求补充上下文，也不与相邻条目合并。',
    '7. 每条译文统一输出为一行，不要插入换行；适当使用中文标点（逗号、句号等）清晰断句，便于字幕自然换行。',
    '8. 每条译文都不得返回空字符串或仅含标点符号（如单独的“。”）；无需翻译时返回原文，译文与原文相同是合法的。',
    '9. 必须仅返回合法 JSON 对象，格式为：{"translations":[{"index":1,"text":"简体中文译文"}]}。',
  ].join('\n');

  const sections: string[] = [];
  if (params.videoTitle) {
    sections.push(`视频标题：${params.videoTitle}`);
  }
  sections.push(`源字幕语言：${params.sourceLanguage}`);
  if (params.videoSummary) {
    sections.push(`视频摘要：${params.videoSummary}`);
  }

  if (params.prevContext.length > 0) {
    sections.push(
      '前文上下文（勿输出）：\n' +
        params.prevContext.map((c) => `[${c.index}] ${c.text.replace(/\n+/g, ' ')}`).join('\n'),
    );
  }

  if (params.nextContext.length > 0) {
    sections.push(
      '后文上下文（勿输出）：\n' +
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
  const { cues, sourceLanguage, videoTitle, videoSummary, deepSeek, signal, onProgress } = params;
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

  const translationsByIndex = new Map<number, string>();
  let completedCues = 0;
  let nextBatchIndex = 0;
  const failure: { error: Error | null } = { error: null };

  await withForwardedAbort(signal, async (internal) => {
    const translateSingleBatch = async (batch: BatchSpec): Promise<Map<number, string>> => {
      const messages = buildTranslationMessages({
        sourceLanguage,
        videoTitle,
        videoSummary,
        prevContext: batch.prevContext,
        targetCues: batch.targetCues,
        nextContext: batch.nextContext,
      });

      return completeWithRetry({
        deepSeek,
        messages,
        timeoutMs: REQUEST_TIMEOUT_MS,
        clock: params.clock,
        signal: internal.signal,
        parse: (content) => parseBatchTranslationsJson(content, batch.targetCues),
      });
    };

    const worker = async (): Promise<void> => {
      while (!failure.error && !internal.signal.aborted) {
        const batch = batches[nextBatchIndex];
        if (batch === undefined) {
          return;
        }
        nextBatchIndex += 1;

        try {
          const batchTranslations = await translateSingleBatch(batch);
          if (internal.signal.aborted || failure.error) {
            return;
          }
          for (const [cueIndex, zhText] of batchTranslations.entries()) {
            translationsByIndex.set(cueIndex, zhText);
          }
          completedCues += batch.targetCues.length;
          onProgress({
            phase: 'translating',
            completedCues: Math.min(completedCues, cues.length),
            totalCues: cues.length,
          });
        } catch (err) {
          if (!failure.error) {
            failure.error = Error.isError(err) ? err : new Error(String(err), { cause: err });
            internal.abort();
          }
          return;
        }
      }
    };

    const workerCount = Math.min(BATCH_CONCURRENCY, batches.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  });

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
}
