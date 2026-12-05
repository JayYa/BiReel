import { DeepSeekPortFailure, type DeepSeekPort } from '../../src/server/subtitles/index.js';
import { extractTargetCues, extractUserMessage, type TargetCue } from './lifecycleJobs.js';

type CompleteArgs = Parameters<DeepSeekPort['complete']>;

export interface FakeDeepSeekCall {
  targetCues: TargetCue[];
  userMessage: string;
  systemMessage: string;
  timeoutMs: number;
  signal: AbortSignal;
}

export type FakeDeepSeekResponder = (call: FakeDeepSeekCall) => string | Promise<string>;

export interface FakeDeepSeek extends DeepSeekPort {
  readonly calls: FakeDeepSeekCall[];
}

export function translationsReply(cues: readonly TargetCue[], translate = (cue: TargetCue) => `中文 ${cue.index}`) {
  return JSON.stringify({ translations: cues.map((cue) => ({ index: cue.index, text: translate(cue) })) });
}

export function deepSeekFailure(message: string, retryable: boolean): DeepSeekPortFailure {
  return new DeepSeekPortFailure(message, retryable);
}

export function createFakeDeepSeek(
  respond: FakeDeepSeekResponder = (call) => translationsReply(call.targetCues),
): FakeDeepSeek {
  const calls: FakeDeepSeekCall[] = [];
  return {
    calls,
    async complete(...[messages, options]: CompleteArgs) {
      const body = { messages };
      const call: FakeDeepSeekCall = {
        targetCues: extractTargetCues(body),
        userMessage: extractUserMessage(body),
        systemMessage: messages.find((message) => message.role === 'system')?.content ?? '',
        timeoutMs: options.timeoutMs,
        signal: options.signal,
      };
      calls.push(call);
      return respond(call);
    },
  };
}
