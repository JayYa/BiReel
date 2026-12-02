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

export function normalizeDeepSeekConfig(input: Partial<DeepSeekConfig>): DeepSeekConfig {
  const trimmedBaseUrl = input.baseUrl?.trim() ?? '';
  if (trimmedBaseUrl) {
    parseDeepSeekBaseUrl(trimmedBaseUrl);
  }
  return {
    apiKey: input.apiKey?.trim() ?? '',
    baseUrl: trimmedBaseUrl ? trimmedBaseUrl.replace(/\/+$/, '') : DEFAULT_DEEPSEEK_BASE_URL,
    model: input.model?.trim() || DEFAULT_DEEPSEEK_MODEL,
  };
}

export function normalizeDeepSeekCompletionsUrl(rawBaseUrl: string): string {
  const parsed = parseDeepSeekBaseUrl((rawBaseUrl || DEFAULT_DEEPSEEK_BASE_URL).trim());

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath.endsWith('/chat/completions')) {
    parsed.pathname = normalizedPath;
  } else {
    parsed.pathname = `${normalizedPath}/chat/completions`;
  }
  return parsed.toString();
}

export interface DeepSeekJsonResponse {
  status: number;
  rawText: string;
  body: unknown;
}

export function postDeepSeekJson(options: {
  url: string;
  apiKey: string;
  payload: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<DeepSeekJsonResponse> {
  const parsedUrl = new URL(options.url);
  const transport = parsedUrl.protocol === 'https:' ? https : http;
  const serialized = JSON.stringify(options.payload);
  const timeoutMs = options.timeoutMs ?? 15_000;

  return new Promise<DeepSeekJsonResponse>((resolve, reject) => {
    if (options.signal?.aborted) {
      const abortErr = new Error('请求已取消');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }

    let settled = false;

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    const resolveOnce = (value: DeepSeekJsonResponse) => {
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
      parsedUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(serialized),
        },
        timeout: timeoutMs,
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
          resolveOnce({
            status: res.statusCode ?? 0,
            rawText,
            body,
          });
        });
      },
    );

    const onAbort = () => {
      const abortErr = new Error('请求已取消');
      abortErr.name = 'AbortError';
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

export interface DeepSeekTestParams {
  apiKey: string;
  clock: Clock;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

export function extractDeepSeekErrorMessage(body: unknown): string {
  if (!isRecord(body)) {
    return '';
  }
  if (isRecord(body.error) && typeof body.error.message === 'string') {
    return body.error.message.trim();
  }
  if (typeof body.message === 'string') {
    return body.message.trim();
  }
  return '';
}

export interface ClassifiedDeepSeekHttpError {
  message: string;
  retryable: boolean;
}

export function classifyDeepSeekHttpError(
  status: number,
  body: unknown,
  model: string,
  context: 'test' | 'translation' = 'test',
): ClassifiedDeepSeekHttpError {
  const detail = extractDeepSeekErrorMessage(body);
  const suffix = detail ? `（${detail}）` : '';

  if (status === 401 || status === 403) {
    return {
      message:
        context === 'translation'
          ? `DeepSeek 认证失败（HTTP ${status}）：请前往「设置」页检查 DeepSeek API Key 是否正确${suffix}`
          : `认证失败（HTTP ${status}）：请检查 DeepSeek API Key 是否正确${suffix}`,
      retryable: false,
    };
  }
  if (status === 402) {
    return {
      message:
        context === 'translation'
          ? `DeepSeek 账户余额不足（HTTP 402）：请充值后重试翻译${suffix}`
          : `账户余额不足（HTTP 402）：请前往 DeepSeek 控制台充值后重试${suffix}`,
      retryable: false,
    };
  }
  if (status === 404) {
    return {
      message:
        context === 'translation'
          ? `DeepSeek 接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」${suffix}`
          : `接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」${suffix}`,
      retryable: false,
    };
  }
  if (status === 400) {
    return {
      message: `DeepSeek 请求参数被拒绝（HTTP 400）${suffix}`,
      retryable: false,
    };
  }
  if (status === 429) {
    return {
      message:
        context === 'translation'
          ? `DeepSeek 接口触发限流（HTTP 429），已自动重试仍失败，请稍后重试翻译${suffix}`
          : `触发接口限流（HTTP 429）：请稍后再试${suffix}`,
      retryable: true,
    };
  }
  if (status === 408 || status >= 500) {
    return {
      message:
        context === 'translation'
          ? `DeepSeek 服务暂时异常（HTTP ${status}），已自动重试仍失败${suffix}`
          : `DeepSeek 接口返回错误（HTTP ${status}）${suffix}`,
      retryable: true,
    };
  }

  return {
    message:
      context === 'translation'
        ? `DeepSeek 接口返回异常状态（HTTP ${status}）${suffix}`
        : `DeepSeek 接口返回错误（HTTP ${status}）${suffix}`,
    retryable: status === 0,
  };
}

export async function testDeepSeekConnection(params: DeepSeekTestParams): Promise<DeepSeekTestResponse> {
  const apiKey = params.apiKey.trim();
  const baseUrl = (params.baseUrl?.trim() || DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, '');
  const model = params.model?.trim() || DEFAULT_DEEPSEEK_MODEL;
  const startedAt = params.clock.now();

  if (!apiKey) {
    return {
      ok: false,
      message: '请先填写或保存 DeepSeek API Key 后再进行连通性测试',
      model,
      baseUrl,
      latencyMs: 0,
    };
  }

  let endpointUrl: string;
  try {
    endpointUrl = normalizeDeepSeekCompletionsUrl(baseUrl);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'DeepSeek Base URL 无效',
      model,
      baseUrl,
      latencyMs: 0,
    };
  }

  try {
    const response = await postDeepSeekJson({
      url: endpointUrl,
      apiKey,
      timeoutMs: params.timeoutMs ?? 15_000,
      payload: {
        model,
        messages: [{ role: 'user', content: '请回复 OK' }],
        max_tokens: 8,
        temperature: 0,
        thinking: { type: 'disabled' },
      },
    });

    const latencyMs = params.clock.now() - startedAt;

    if (response.status < 200 || response.status >= 300) {
      const classified = classifyDeepSeekHttpError(response.status, response.body, model, 'test');
      return {
        ok: false,
        message: classified.message,
        model,
        baseUrl,
        latencyMs,
      };
    }

    return {
      ok: true,
      message: `连接成功，模型 ${model} 响应正常`,
      model,
      baseUrl,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = params.clock.now() - startedAt;
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isTimeout =
      (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
      rawMsg.toLowerCase().includes('timeout');
    return {
      ok: false,
      message: isTimeout ? '连接 DeepSeek 超时，请检查网络连接或 Base URL 设置' : `无法连接 DeepSeek 服务：${rawMsg}`,
      model,
      baseUrl,
      latencyMs,
    };
  }
}
