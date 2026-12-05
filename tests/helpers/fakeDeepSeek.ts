import { DeepSeekPortFailure, type DeepSeekPort } from '../../src/server/subtitles/index.js';
import {
  extractSubtitleText,
  extractTargetCues,
  extractUserMessage,
  isPreAnalysisRequest,
  type TargetCue,
} from './lifecycleJobs.js';

type CompleteArgs = Parameters<DeepSeekPort['complete']>;

export interface FakeDeepSeekCall {
  targetCues: TargetCue[];
  userMessage: string;
  systemMessage: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export interface FakePreAnalysisCall {
  subtitleText: string;
  userMessage: string;
  systemMessage: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export type FakeDeepSeekResponder = (call: FakeDeepSeekCall) => string | Promise<string>;
export type FakePreAnalysisResponder = (call: FakePreAnalysisCall) => string | Promise<string>;

export interface FakeDeepSeek extends DeepSeekPort {
  readonly calls: FakeDeepSeekCall[];
  readonly preAnalysisCalls: FakePreAnalysisCall[];
  readonly requestOrder: Array<'preAnalysis' | 'translation'>;
}

export const DEFAULT_VIDEO_SUMMARY = '测试视频摘要';

export function translationsReply(cues: readonly TargetCue[], translate = (cue: TargetCue) => `中文 ${cue.index}`) {
  return JSON.stringify({ translations: cues.map((cue) => ({ index: cue.index, text: translate(cue) })) });
}

export function preAnalysisReply(summary = DEFAULT_VIDEO_SUMMARY) {
  return JSON.stringify({ summary });
}

export function deepSeekFailure(message: string, retryable: boolean): DeepSeekPortFailure {
  return new DeepSeekPortFailure(message, retryable);
}

export function createFakeDeepSeek(
  respond: FakeDeepSeekResponder = (call) => translationsReply(call.targetCues),
  respondToPreAnalysis: FakePreAnalysisResponder = () => preAnalysisReply(),
): FakeDeepSeek {
  const calls: FakeDeepSeekCall[] = [];
  const preAnalysisCalls: FakePreAnalysisCall[] = [];
  const requestOrder: Array<'preAnalysis' | 'translation'> = [];
  return {
    calls,
    preAnalysisCalls,
    requestOrder,
    async complete(...[messages, options]: CompleteArgs) {
      const body = { messages };
      if (isPreAnalysisRequest(body)) {
        const call: FakePreAnalysisCall = {
          subtitleText: extractSubtitleText(body),
          userMessage: extractUserMessage(body),
          systemMessage: messages.find((message) => message.role === 'system')?.content ?? '',
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        };
        preAnalysisCalls.push(call);
        requestOrder.push('preAnalysis');
        return respondToPreAnalysis(call);
      }
      const call: FakeDeepSeekCall = {
        targetCues: extractTargetCues(body),
        userMessage: extractUserMessage(body),
        systemMessage: messages.find((message) => message.role === 'system')?.content ?? '',
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      };
      calls.push(call);
      requestOrder.push('translation');
      return respond(call);
    },
  };
}
