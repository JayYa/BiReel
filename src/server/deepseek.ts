import http from 'node:http';
import https from 'node:https';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type DeepSeekConfig,
  type DeepSeekTestResponse,
} from '../shared/types.js';
import type { Clock } from './clock.js';
import { isRecord } from '../shared/guards.js';

function parseDeepSeekBaseUrl(trimmedBaseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(trimmedBaseUrl);
  } catch {
    throw new Error('DeepSeek Base URL 格式不正确，请填写有效的 http(s) 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('DeepSeek Base URL 仅支持 http:// 或 https:// 协议');
  }
  return parsed;
}

function baseUrlOf(baseUrl: string | undefined): string {
  const trimmed = baseUrl?.trim() ?? '';
  return trimmed ? trimmed.replace(/\/+$/, '') : DEFAULT_DEEPSEEK_BASE_URL;
}

function modelOf(model: string | undefined): string {
  return model?.trim() || DEFAULT_DEEPSEEK_MODEL;
}

export function normalizeDeepSeekConfig(input: Partial<DeepSeekConfig>): DeepSeekConfig {
  const trimmedBaseUrl = input.baseUrl?.trim() ?? '';
  if (trimmedBaseUrl) {
    parseDeepSeekBaseUrl(trimmedBaseUrl);
  }
  return {
    apiKey: input.apiKey ?? '',
    baseUrl: baseUrlOf(trimmedBaseUrl),
    model: modelOf(input.model),
  };
}

function isValidDeepSeekBaseUrl(trimmedBaseUrl: string): boolean {
  try {
    parseDeepSeekBaseUrl(trimmedBaseUrl);
    return true;
  } catch {
    return false;
  }
}

export function normalizeDeepSeekConfigOrDefaultBaseUrl(input: Partial<DeepSeekConfig>): DeepSeekConfig {
  const trimmedBaseUrl = input.baseUrl?.trim() ?? '';
  const baseUrl = trimmedBaseUrl && isValidDeepSeekBaseUrl(trimmedBaseUrl) ? trimmedBaseUrl : '';
  return normalizeDeepSeekConfig({ ...input, baseUrl });
}

function completionsUrlOf(baseUrl: string): URL {
  const parsed = new URL(baseUrl);
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = normalizedPath.endsWith('/chat/completions')
    ? normalizedPath
    : `${normalizedPath}/chat/completions`;
  return parsed;
}

export interface DeepSeekMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DeepSeekCompleteOptions {
  timeoutMs: number;
  signal: AbortSignal;
}

export interface DeepSeekAdapter {
  testConnection(): Promise<DeepSeekTestResponse>;
  complete(messages: readonly DeepSeekMessage[], options: DeepSeekCompleteOptions): Promise<string>;
}

export function isRetryableDeepSeekError(err: unknown): err is DeepSeekCompletionError {
  return err instanceof DeepSeekCompletionError && err.retryable;
}

export class DeepSeekCompletionError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'DeepSeekCompletionError';
    this.retryable = retryable;
  }
}

interface JsonResponse {
  status: number;
  body: unknown;
}

function createAbortError(): Error {
  const abortErr = new Error('请求已取消');
  abortErr.name = 'AbortError';
  return abortErr;
}

function postJson(options: {
  url: URL;
  apiKey: string;
  payload: unknown;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}): Promise<JsonResponse> {
  const transport = options.url.protocol === 'https:' ? https : http;
  const serialized = JSON.stringify(options.payload);

  return new Promise<JsonResponse>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let settled = false;

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    const resolveOnce = (value: JsonResponse) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const rejectOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const req = transport.request(
      options.url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(serialized),
        },
        timeout: options.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', (err) => {
          rejectOnce(err);
        });
        res.on('close', () => {
          if (!settled && !res.complete) {
            rejectOnce(new Error('DeepSeek 响应连接提前中断'));
          }
        });
        res.on('end', () => {
          if (!res.complete) {
            rejectOnce(new Error('DeepSeek 响应连接提前中断'));
            return;
          }
          const rawText = Buffer.concat(chunks).toString('utf8');
          let body: unknown;
          try {
            body = rawText ? JSON.parse(rawText) : undefined;
          } catch {
            body = undefined;
          }
          resolveOnce({ status: res.statusCode ?? 0, body });
        });
      },
    );

    const onAbort = () => {
      const abortErr = createAbortError();
      req.destroy(abortErr);
      rejectOnce(abortErr);
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => {
      const timeoutErr = new Error('连接超时');
      timeoutErr.name = 'TimeoutError';
      req.destroy(timeoutErr);
      rejectOnce(timeoutErr);
    });

    req.on('error', (err) => {
      rejectOnce(err);
    });

    req.write(serialized);
    req.end();
  });
}

function isTimeoutError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'TimeoutError') ||
    (err instanceof Error ? err.message : String(err)).toLowerCase().includes('timeout')
  );
}

function errorDetailSuffix(body: unknown): string {
  let detail = '';
  if (isRecord(body)) {
    if (isRecord(body.error) && typeof body.error.message === 'string') {
      detail = body.error.message.trim();
    } else if (typeof body.message === 'string') {
      detail = body.message.trim();
    }
  }
  return detail ? `（${detail}）` : '';
}

interface HttpErrorMessages {
  auth(status: number, suffix: string): string;
  insufficientBalance(suffix: string): string;
  notFound(model: string, suffix: string): string;
  rateLimited(suffix: string): string;
  serverError(status: number, suffix: string): string;
  other(status: number, suffix: string): string;
}

const testUnexpectedStatus = (status: number, suffix: string) => `DeepSeek 接口返回错误（HTTP ${status}）${suffix}`;

const TEST_MESSAGES: HttpErrorMessages = {
  auth: (status, suffix) => `认证失败（HTTP ${status}）：请检查 DeepSeek API Key 是否正确${suffix}`,
  insufficientBalance: (suffix) => `账户余额不足（HTTP 402）：请前往 DeepSeek 控制台充值后重试${suffix}`,
  notFound: (model, suffix) => `接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」${suffix}`,
  rateLimited: (suffix) => `触发接口限流（HTTP 429）：请稍后再试${suffix}`,
  serverError: testUnexpectedStatus,
  other: testUnexpectedStatus,
};

const COMPLETION_MESSAGES: HttpErrorMessages = {
  auth: (status, suffix) =>
    `DeepSeek 认证失败（HTTP ${status}）：请前往「设置」页检查 DeepSeek API Key 是否正确${suffix}`,
  insufficientBalance: (suffix) => `DeepSeek 账户余额不足（HTTP 402）：请充值后重试翻译${suffix}`,
  notFound: (model, suffix) => `DeepSeek 接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」${suffix}`,
  rateLimited: (suffix) => `DeepSeek 接口触发限流（HTTP 429），已自动重试仍失败，请稍后重试翻译${suffix}`,
  serverError: (status, suffix) => `DeepSeek 服务暂时异常（HTTP ${status}），已自动重试仍失败${suffix}`,
  other: (status, suffix) => `DeepSeek 接口返回异常状态（HTTP ${status}）${suffix}`,
};

function classifyHttpError(
  status: number,
  body: unknown,
  model: string,
  messages: HttpErrorMessages,
): { message: string; retryable: boolean } {
  const suffix = errorDetailSuffix(body);
  if (status === 401 || status === 403) {
    return { message: messages.auth(status, suffix), retryable: false };
  }
  if (status === 402) {
    return { message: messages.insufficientBalance(suffix), retryable: false };
  }
  if (status === 404) {
    return { message: messages.notFound(model, suffix), retryable: false };
  }
  if (status === 400) {
    return { message: `DeepSeek 请求参数被拒绝（HTTP 400）${suffix}`, retryable: false };
  }
  if (status === 429) {
    return { message: messages.rateLimited(suffix), retryable: true };
  }
  if (status === 408 || status >= 500) {
    return { message: messages.serverError(status, suffix), retryable: true };
  }
  return { message: messages.other(status, suffix), retryable: status === 0 };
}

function extractAssistantContent(body: unknown): string {
  if (!isRecord(body)) {
    throw new DeepSeekCompletionError('DeepSeek 返回了空的响应体，无法解析翻译结果', true);
  }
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

const TEST_CONNECTION_TIMEOUT_MS = 15_000;
const MISSING_TEST_KEY_MESSAGE = '请先填写或保存 DeepSeek API Key 后再进行连通性测试';

function failedTest(message: string, shown: { model: string; baseUrl: string }): DeepSeekTestResponse {
  return { ok: false, message, model: shown.model, baseUrl: shown.baseUrl, latencyMs: 0 };
}

export async function testDeepSeekConnection(
  input: Partial<DeepSeekConfig>,
  deps: { clock: Clock },
): Promise<DeepSeekTestResponse> {
  const shown = { model: modelOf(input.model), baseUrl: baseUrlOf(input.baseUrl) };
  if (!input.apiKey?.trim()) {
    return failedTest(MISSING_TEST_KEY_MESSAGE, shown);
  }
  let config: DeepSeekConfig;
  try {
    config = normalizeDeepSeekConfig(input);
  } catch (err) {
    return failedTest(err instanceof Error ? err.message : 'DeepSeek Base URL 无效', shown);
  }
  return createDeepSeekAdapter(config, deps).testConnection();
}

export function createDeepSeekAdapter(config: DeepSeekConfig, deps: { clock: Clock }): DeepSeekAdapter {
  const { baseUrl, model } = config;
  const apiKey = config.apiKey.trim();
  const url = completionsUrlOf(baseUrl);

  return {
    async testConnection() {
      if (!apiKey) {
        return failedTest(MISSING_TEST_KEY_MESSAGE, config);
      }

      const startedAt = deps.clock.now();
      try {
        const response = await postJson({
          url,
          apiKey,
          timeoutMs: TEST_CONNECTION_TIMEOUT_MS,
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
          const { message } = classifyHttpError(response.status, response.body, model, TEST_MESSAGES);
          return { ok: false, message, model, baseUrl, latencyMs };
        }
        return { ok: true, message: `连接成功，模型 ${model} 响应正常`, model, baseUrl, latencyMs };
      } catch (err) {
        const latencyMs = deps.clock.now() - startedAt;
        const message = isTimeoutError(err)
          ? '连接 DeepSeek 超时，请检查网络连接或 Base URL 设置'
          : `无法连接 DeepSeek 服务：${err instanceof Error ? err.message : String(err)}`;
        return { ok: false, message, model, baseUrl, latencyMs };
      }
    },

    async complete(messages, options) {
      let response: JsonResponse;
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
        if (options.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw createAbortError();
        }
        throw new DeepSeekCompletionError(
          isTimeoutError(err)
            ? 'DeepSeek 翻译请求超时（已自动重试），请检查网络连接后重试翻译'
            : `DeepSeek 网络请求失败：${err instanceof Error ? err.message : String(err)}`,
          true,
        );
      }

      if (response.status < 200 || response.status >= 300) {
        const classified = classifyHttpError(response.status, response.body, model, COMPLETION_MESSAGES);
        throw new DeepSeekCompletionError(classified.message, classified.retryable);
      }
      return extractAssistantContent(response.body);
    },
  };
}
