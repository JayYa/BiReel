import { isRecord } from '../../shared/guards.js';
import type { CustomTerm, CustomTermInput } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import { KEEP_SOURCE, customTermLines } from './customTerms.js';
import type { DeepSeekMessage, DeepSeekPort } from './deepSeekPort.js';
import { MalformedReplyError, completeWithRetry, createAbortError, isAbortError } from './deepSeekRequest.js';
import type { SubtitleCue } from './pipeline.js';

export interface PreAnalysis {
  videoSummary: string;
  terms: CustomTermInput[];
}

interface SegmentAnalysis {
  summary: string;
  terms: CustomTermInput[];
}

export interface PreAnalyzeParams {
  cues: readonly SubtitleCue[];
  sourceLanguage: string;
  videoTitle: string;
  customTerms: readonly CustomTerm[];
  deepSeek: DeepSeekPort;
  clock: Clock;
  signal: AbortSignal;
}

const SEGMENT_MAX_CHARS = 60_000;
const REQUEST_TIMEOUT_MS = 120_000;
const SEGMENT_MAX_TERMS = 50;

function subtitleLines(cues: readonly SubtitleCue[]): string[] {
  return cues.map((cue) => cue.text.replace(/\s+/g, ' ').trim()).filter((line) => line.length > 0);
}

function splitIntoSegments(lines: readonly string[]): string[] {
  const segments: string[] = [];
  let current = '';
  const push = (piece: string) => {
    if (current && current.length + 1 + piece.length > SEGMENT_MAX_CHARS) {
      segments.push(current);
      current = '';
    }
    current = current ? `${current}\n${piece}` : piece;
  };
  for (const line of lines) {
    for (let start = 0; start < line.length; start += SEGMENT_MAX_CHARS) {
      push(line.slice(start, start + SEGMENT_MAX_CHARS));
    }
  }
  if (current) {
    segments.push(current);
  }
  return segments;
}

function buildPreAnalysisMessages(params: {
  sourceLanguage: string;
  videoTitle: string;
  customTerms: readonly CustomTerm[];
  segmentText: string;
}): DeepSeekMessage[] {
  const systemPrompt = [
    '你是一名视频字幕分析专家。在逐批翻译字幕之前，你需要通读整份字幕原文，为译者写一段视频摘要，并抽取需要统一译法的术语。',
    '要求：',
    '1. 视频摘要用简体中文写成，说明视频的主题、所属领域、说话人（身份与人数）以及整体语气，帮助译者判断多义词与代词的含义。',
    '2. 摘要控制在 300 字以内，不要逐句复述字幕内容。',
    `3. 只抽取人名、地名、组织、品牌、产品名和领域术语（可以是多词短语），不要抽取普通词汇，最多 ${SEGMENT_MAX_TERMS} 条。`,
    '4. 每条术语给出原文 source（与字幕中的写法一致）、简体中文译法 target（应保留原文不译时填空字符串）和适用场景 note（简要说明该译法适用的含义或领域）。',
    '5. 已有术语表中的译法适用于本视频时直接沿用，不要再列出；只有原文不在已有术语表中，或本视频中的含义与已有的所有译法都不同时，才列出该术语。',
    '6. 必须仅返回合法 JSON 对象，格式为：{"summary":"视频摘要","terms":[{"source":"原文","target":"译法","note":"适用场景"}]}。没有术语时 terms 为空数组。',
  ].join('\n');

  const sections: string[] = [];
  if (params.videoTitle) {
    sections.push(`视频标题：${params.videoTitle}`);
  }
  sections.push(`源字幕语言：${params.sourceLanguage}`);
  if (params.customTerms.length > 0) {
    sections.push(
      [
        `已有术语表（本视频中出现过的 Custom Terms；译法为“${KEEP_SOURCE}”表示原样保留、不翻译）：`,
        ...customTermLines(params.customTerms),
      ].join('\n'),
    );
  }
  sections.push(`SUBTITLE_TEXT:\n${params.segmentText}`);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

function parseSegmentAnalysis(rawContent: string): SegmentAnalysis {
  let cleaned = rawContent.trim();
  const fenced = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1];
  if (fenced !== undefined) {
    cleaned = fenced.trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new MalformedReplyError('DeepSeek 返回的预分析结果不是合法 JSON（已自动重试）');
  }

  const summary = isRecord(parsed) && typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  if (!summary) {
    throw new MalformedReplyError('DeepSeek 返回的预分析结果缺少视频摘要（已自动重试）');
  }
  const rawTerms = isRecord(parsed) ? parsed.terms : undefined;
  if (rawTerms !== undefined && !Array.isArray(rawTerms)) {
    throw new MalformedReplyError('DeepSeek 返回的预分析术语格式无效（已自动重试）');
  }
  return { summary, terms: parseTerms(rawTerms ?? []).slice(0, SEGMENT_MAX_TERMS) };
}

function textField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function parseTerms(rawTerms: readonly unknown[]): CustomTermInput[] {
  return rawTerms.flatMap((item) => {
    if (!isRecord(item)) return [];
    const term = {
      source: textField(item, 'source'),
      target: textField(item, 'target'),
      note: textField(item, 'note'),
    };
    return term.source ? [term] : [];
  });
}

function mergeSegmentAnalyses(segments: readonly SegmentAnalysis[]): PreAnalysis {
  const terms: CustomTermInput[] = [];
  for (const segment of segments) {
    const earlierSources = new Set(terms.map((term) => term.source.toLowerCase()));
    terms.push(...segment.terms.filter((term) => !earlierSources.has(term.source.toLowerCase())));
  }
  return { videoSummary: segments[0]?.summary ?? '', terms };
}

export async function preAnalyzeSubtitle(params: PreAnalyzeParams): Promise<PreAnalysis> {
  const segments = splitIntoSegments(subtitleLines(params.cues));
  if (segments.length === 0) {
    return { videoSummary: '', terms: [] };
  }
  if (params.signal.aborted) {
    throw createAbortError();
  }

  const internalAbortController = new AbortController();
  const onExternalAbort = () => internalAbortController.abort();
  params.signal.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const analyses = await Promise.all(
      segments.map(async (segmentText) => {
        try {
          return await completeWithRetry({
            deepSeek: params.deepSeek,
            messages: buildPreAnalysisMessages({
              sourceLanguage: params.sourceLanguage,
              videoTitle: params.videoTitle,
              customTerms: params.customTerms,
              segmentText,
            }),
            timeoutMs: REQUEST_TIMEOUT_MS,
            clock: params.clock,
            signal: internalAbortController.signal,
            parse: parseSegmentAnalysis,
          });
        } catch (err) {
          internalAbortController.abort();
          throw err;
        }
      }),
    );
    return mergeSegmentAnalyses(analyses);
  } catch (err) {
    if (params.signal.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`全文预分析失败：${detail}`, { cause: err });
  } finally {
    params.signal.removeEventListener('abort', onExternalAbort);
  }
}
