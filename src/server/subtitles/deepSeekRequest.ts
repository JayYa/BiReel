import type { Clock } from '../clock.js';
import { DeepSeekPortFailure, type DeepSeekMessage, type DeepSeekPort } from './deepSeekPort.js';

const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 600;

export class MalformedReplyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedReplyError';
  }
}

function isRetryable(err: unknown): boolean {
  return err instanceof MalformedReplyError || (err instanceof DeepSeekPortFailure && err.retryable);
}

export function parseJsonReply(rawContent: string, invalidJsonMessage: string): unknown {
  const trimmed = rawContent.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1];
  try {
    return JSON.parse(fenced ?? trimmed);
  } catch {
    throw new MalformedReplyError(invalidJsonMessage);
  }
}

export async function withForwardedAbort<T>(
  signal: AbortSignal,
  run: (internal: AbortController) => Promise<T>,
): Promise<T> {
  const internal = new AbortController();
  const onExternalAbort = () => internal.abort();
  signal.addEventListener('abort', onExternalAbort, { once: true });
  try {
    return await run(internal);
  } finally {
    signal.removeEventListener('abort', onExternalAbort);
  }
}

export function createAbortError(message = '翻译任务已取消'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return Error.isError(err) && err.name === 'AbortError';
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

export async function completeWithRetry<T>(params: {
  deepSeek: DeepSeekPort;
  messages: readonly DeepSeekMessage[];
  timeoutMs: number;
  clock: Clock;
  signal: AbortSignal;
  parse: (content: string) => T;
}): Promise<T> {
  const { signal } = params;
  let lastError: unknown;
  let correctionTurn: readonly DeepSeekMessage[] = [];
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (signal.aborted) {
      throw createAbortError();
    }

    if (attempt > 0) {
      const delayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
      await sleepWithAbort(params.clock, delayMs, signal);
    }

    let content: string | undefined;
    try {
      const messages = correctionTurn.length > 0 ? [...params.messages, ...correctionTurn] : params.messages;
      content = await params.deepSeek.complete(messages, { timeoutMs: params.timeoutMs, signal });
      return params.parse(content);
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        throw createAbortError();
      }

      lastError = err;
      if (err instanceof MalformedReplyError && content !== undefined && content.trim().length > 0) {
        correctionTurn = [
          { role: 'assistant', content },
          { role: 'user', content: `上一次输出未通过校验：${err.message}。请修正问题并重新仅返回合法 JSON。` },
        ];
      }
      if (!isRetryable(err) || attempt === MAX_RETRIES) {
        throw err;
      }
    }
  }

  throw Error.isError(lastError) ? lastError : new Error('DeepSeek 请求失败');
}
