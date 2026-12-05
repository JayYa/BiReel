import { isRecord } from '../../shared/guards.js';
import type { Clock } from '../clock.js';
import { CodedError } from '../codedError.js';
import type { DeepSeekMessage, DeepSeekPort } from './deepSeekPort.js';
import {
  MalformedReplyError,
  completeWithRetry,
  createAbortError,
  isAbortError,
  parseJsonReply,
} from './deepSeekRequest.js';
import type { SubtitleCue } from './pipeline.js';
import { collapseWhitespace } from './text.js';

export class PreAnalysisFailedError extends CodedError<'PRE_ANALYSIS_FAILED'> {
  constructor(detail: string, options?: ErrorOptions) {
    super('PRE_ANALYSIS_FAILED', `全文预分析失败：${detail}`, options);
  }
}

export interface PreAnalyzeParams {
  cues: readonly SubtitleCue[];
  sourceLanguage: string;
  videoTitle: string;
  deepSeek: DeepSeekPort;
  clock: Clock;
  signal: AbortSignal;
}

const MAX_ANALYSED_CHARS = 60_000;
const REQUEST_TIMEOUT_MS = 120_000;

function leadingSubtitleText(cues: readonly SubtitleCue[]): string {
  let text = '';
  for (const cue of cues) {
    const line = collapseWhitespace(cue.text);
    if (!line) continue;
    const next = text ? `${text}\n${line}` : line;
    if (next.length > MAX_ANALYSED_CHARS) {
      return text || line.slice(0, MAX_ANALYSED_CHARS);
    }
    text = next;
  }
  return text;
}

function buildPreAnalysisMessages(params: {
  sourceLanguage: string;
  videoTitle: string;
  subtitleText: string;
}): DeepSeekMessage[] {
  const systemPrompt = [
    '你是一名视频字幕分析专家。在逐批翻译字幕之前，你需要阅读字幕原文（较长的视频只提供开头部分），为译者写一段视频摘要。',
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
  sections.push(`SUBTITLE_TEXT:\n${params.subtitleText}`);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

function parseVideoSummary(rawContent: string): string {
  const parsed = parseJsonReply(rawContent, 'DeepSeek 返回的预分析结果不是合法 JSON（已自动重试）');
  const summary = isRecord(parsed) && typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  if (!summary) {
    throw new MalformedReplyError('DeepSeek 返回的预分析结果缺少视频摘要（已自动重试）');
  }
  return summary;
}

export async function preAnalyzeSubtitle(params: PreAnalyzeParams): Promise<string> {
  const subtitleText = leadingSubtitleText(params.cues);
  if (!subtitleText) {
    return '';
  }
  if (params.signal.aborted) {
    throw createAbortError();
  }

  try {
    return await completeWithRetry({
      deepSeek: params.deepSeek,
      messages: buildPreAnalysisMessages({
        sourceLanguage: params.sourceLanguage,
        videoTitle: params.videoTitle,
        subtitleText,
      }),
      timeoutMs: REQUEST_TIMEOUT_MS,
      clock: params.clock,
      signal: params.signal,
      parse: parseVideoSummary,
    });
  } catch (err) {
    if (params.signal.aborted || isAbortError(err)) {
      throw createAbortError();
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new PreAnalysisFailedError(detail, { cause: err });
  }
}
