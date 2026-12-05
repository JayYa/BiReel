import { isRecord } from '../../shared/guards.js';
import type { Clock } from '../clock.js';
import type { DeepSeekMessage, DeepSeekPort } from './deepSeekPort.js';
import { MalformedReplyError, completeWithRetry, createAbortError, isAbortError } from './deepSeekRequest.js';
import type { SubtitleCue } from './pipeline.js';

export interface PreAnalysis {
  videoSummary: string;
}

interface SegmentAnalysis {
  summary: string;
}

export interface PreAnalyzeParams {
  cues: readonly SubtitleCue[];
  sourceLanguage: string;
  videoTitle: string;
  deepSeek: DeepSeekPort;
  clock: Clock;
  signal: AbortSignal;
}

const SEGMENT_MAX_CHARS = 60_000;
const REQUEST_TIMEOUT_MS = 120_000;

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
  segmentText: string;
}): DeepSeekMessage[] {
  const systemPrompt = [
    '你是一名视频字幕分析专家。在逐批翻译字幕之前，你需要通读整份字幕原文，为译者写一段视频摘要。',
    '要求：',
    '1. 视频摘要用简体中文写成，说明视频的主题、所属领域、说话人（身份与人数）以及整体语气，帮助译者判断多义词与代词的含义。',
    '2. 摘要控制在 300 字以内，不要逐句复述字幕内容。',
    '3. 必须仅返回合法 JSON 对象，格式为：{"summary":"视频摘要"}。',
  ].join('\n');

  const sections: string[] = [];
  if (params.videoTitle) {
    sections.push(`视频标题：${params.videoTitle}`);
  }
  sections.push(`源字幕语言：${params.sourceLanguage}`);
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
  return { summary };
}

function mergeSegmentAnalyses(segments: readonly SegmentAnalysis[]): PreAnalysis {
  return { videoSummary: segments[0]?.summary ?? '' };
}

export async function preAnalyzeSubtitle(params: PreAnalyzeParams): Promise<PreAnalysis> {
  const segments = splitIntoSegments(subtitleLines(params.cues));
  if (segments.length === 0) {
    return { videoSummary: '' };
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
