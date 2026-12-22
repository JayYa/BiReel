import { isRecord } from '../shared/guards.js';
import type { DeepSeekConfig, DeepSeekTestResponse } from '../shared/types.js';
import type { Clock } from './clock.js';
import { DeepSeekPortFailure, type DeepSeekPort } from './subtitles/index.js';

function completionsUrlOf(baseUrl: string): URL {
  const parsed = new URL(baseUrl);
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = normalizedPath.endsWith('/chat/completions')
    ? normalizedPath
    : `${normalizedPath}/chat/completions`;
  return parsed;
}

export class DeepSeekCompletionError extends DeepSeekPortFailure {
  constructor(message: string, retryable: boolean) {
    super(message, retryable);
    this.name = 'DeepSeekCompletionError';
  }
}

function createAbortError(): Error {
  const err = new Error('请求已取消');
  err.name = 'AbortError';
  return err;
}

async function postJson(options: {
  url: URL;
  apiKey: string;
  payload: unknown;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}): Promise<{ status: number; body: unknown }> {
  if (options.signal?.aborted) throw createAbortError();
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(options.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(options.payload),
    signal,
  });
  const rawText = await res.text();
  let body: unknown;
  try {
    body = rawText ? JSON.parse(rawText) : undefined;
  } catch {
    body = undefined;
  }
  return { status: res.status, body };
}

function isTimeoutError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'TimeoutError') ||
    (err instanceof Error ? err.message : String(err)).toLowerCase().includes('timeout')
  );
}

function errorDetailSuffix(body: unknown): string {
  const detail = isRecord(body)
    ? isRecord(body.error) && typeof body.error.message === 'string'
      ? body.error.message.trim()
      : typeof body.message === 'string'
        ? body.message.trim()
        : ''
    : '';
  return detail ? `（${detail}）` : '';
}

function classifyHttpError(
  status: number,
  body: unknown,
  model: string,
  mode: 'test' | 'completion',
): { message: string; retryable: boolean } {
  const s = errorDetailSuffix(body);
  if (status === 401 || status === 403) {
    return {
      message:
        mode === 'test'
          ? `认证失败（HTTP ${status}）：请检查 DeepSeek API Key 是否正确${s}`
          : `DeepSeek 认证失败（HTTP ${status}）：请前往「设置」页检查 DeepSeek API Key 是否正确${s}`,
      retryable: false,
    };
  }
  if (status === 402) {
    return {
      message:
        mode === 'test'
          ? `账户余额不足（HTTP 402）：请前往 DeepSeek 控制台充值后重试${s}`
          : `DeepSeek 账户余额不足（HTTP 402）：请充值后重试翻译${s}`,
      retryable: false,
    };
  }
  if (status === 404) {
    return {
      message: `${mode === 'test' ? '' : 'DeepSeek '}接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」${s}`,
      retryable: false,
    };
  }
  if (status === 400) return { message: `DeepSeek 请求参数被拒绝（HTTP 400）${s}`, retryable: false };
  if (status === 429) {
    return {
      message:
        mode === 'test'
          ? `触发接口限流（HTTP 429）：请稍后再试${s}`
          : `DeepSeek 接口触发限流（HTTP 429），已自动重试仍失败，请稍后重试翻译${s}`,
      retryable: true,
    };
  }
  if (status === 408 || status >= 500) {
    return {
      message:
        mode === 'test'
          ? `DeepSeek 接口返回错误（HTTP ${status}）${s}`
          : `DeepSeek 服务暂时异常（HTTP ${status}），已自动重试仍失败${s}`,
      retryable: true,
    };
  }
  return {
    message:
      mode === 'test'
        ? `DeepSeek 接口返回错误（HTTP ${status}）${s}`
        : `DeepSeek 接口返回异常状态（HTTP ${status}）${s}`,
    retryable: status === 0,
  };
}

function extractAssistantContent(body: unknown): string {
  if (!isRecord(body)) throw new DeepSeekCompletionError('DeepSeek 返回了空的响应体，无法解析翻译结果', true);
  const choices = body.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new DeepSeekCompletionError('DeepSeek 响应缺少 choices 字段，无法解析翻译结果', true);
  }
  const first: unknown = choices[0];
  const message = isRecord(first) ? first.message : undefined;
  const content = isRecord(message) ? message.content : undefined;
  if (typeof content !== 'string' || !content.trim()) {
    throw new DeepSeekCompletionError('DeepSeek 返回的翻译文本为空', true);
  }
  return content.trim();
}

export async function testDeepSeekConnection(
  config: DeepSeekConfig,
  deps: { clock: Clock },
): Promise<DeepSeekTestResponse> {
  const { apiKey, baseUrl, model } = config;
  const startedAt = deps.clock.now();
  try {
    const response = await postJson({
      url: completionsUrlOf(baseUrl),
      apiKey,
      timeoutMs: 15_000,
      signal: undefined,
      payload: {
        model,
        messages: [{ role: 'user', content: '请回复 OK' }],
        max_tokens: 8,
        temperature: 0,
        thinking: { type: 'disabled' },
      },
    });
    const latencyMs = deps.clock.now() - startedAt;
    if (response.status < 200 || response.status >= 300) {
      return {
        ok: false,
        message: classifyHttpError(response.status, response.body, model, 'test').message,
        model,
        baseUrl,
        latencyMs,
      };
    }
    return { ok: true, message: `连接成功，模型 ${model} 响应正常`, model, baseUrl, latencyMs };
  } catch (err) {
    const latencyMs = deps.clock.now() - startedAt;
    const message = isTimeoutError(err)
      ? '连接 DeepSeek 超时，请检查网络连接或 Base URL 设置'
      : `无法连接 DeepSeek 服务：${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, message, model, baseUrl, latencyMs };
  }
}

export function createDeepSeekAdapter(config: DeepSeekConfig): DeepSeekPort {
  const { baseUrl, model } = config;
  const apiKey = config.apiKey.trim();
  const url = completionsUrlOf(baseUrl);
  return {
    async complete(messages, options) {
      let response: { status: number; body: unknown };
      try {
        response = await postJson({
          url,
          apiKey,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
          payload: {
            model,
            messages,
            temperature: 0.2,
            response_format: { type: 'json_object' },
            thinking: { type: 'disabled' },
          },
        });
      } catch (err) {
        if (options.signal.aborted || (err instanceof Error && err.name === 'AbortError')) throw createAbortError();
        throw new DeepSeekCompletionError(
          isTimeoutError(err)
            ? 'DeepSeek 翻译请求超时（已自动重试），请检查网络连接后重试翻译'
            : `DeepSeek 网络请求失败：${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      }
      if (response.status < 200 || response.status >= 300) {
        const classified = classifyHttpError(response.status, response.body, model, 'completion');
        throw new DeepSeekCompletionError(classified.message, classified.retryable);
      }
      return extractAssistantContent(response.body);
    },
  };
}
