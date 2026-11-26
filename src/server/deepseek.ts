import http from 'node:http';
import https from 'node:https';
import {
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_DEEPSEEK_MODEL,
  type DeepSeekTestResponse,
} from '../shared/types.js';

export function normalizeDeepSeekCompletionsUrl(rawBaseUrl: string): string {
  const trimmed = (rawBaseUrl || DEFAULT_DEEPSEEK_BASE_URL).trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('DeepSeek Base URL 格式不正确，请填写有效的 http(s) 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('DeepSeek Base URL 仅支持 http:// 或 https:// 协议');
  }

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
        res.on('end', () => {
          cleanup();
          const rawText = Buffer.concat(chunks).toString('utf8');
          let body: unknown = undefined;
          try {
            body = rawText ? JSON.parse(rawText) : undefined;
          } catch {
            body = undefined;
          }
          resolve({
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
    };

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort);
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => {
      const timeoutErr = new Error('连接超时');
      timeoutErr.name = 'TimeoutError';
      req.destroy(timeoutErr);
    });

    req.on('error', (err) => {
      cleanup();
      reject(err);
    });

    req.write(serialized);
    req.end();
  });
}

export interface DeepSeekTestParams {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

function extractRemoteErrorMessage(body: unknown): string {
  if (!body || typeof body !== 'object') {
    return '';
  }
  const record = body as Record<string, unknown>;
  if (record.error && typeof record.error === 'object') {
    const errObj = record.error as Record<string, unknown>;
    if (typeof errObj.message === 'string') {
      return errObj.message.trim();
    }
  }
  if (typeof record.message === 'string') {
    return record.message.trim();
  }
  return '';
}

export async function testDeepSeekConnection(
  params: DeepSeekTestParams,
): Promise<DeepSeekTestResponse> {
  const apiKey = params.apiKey.trim();
  const baseUrl = (params.baseUrl?.trim() || DEFAULT_DEEPSEEK_BASE_URL).replace(/\/+$/, '');
  const model = params.model?.trim() || DEFAULT_DEEPSEEK_MODEL;
  const startedAt = Date.now();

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

    const latencyMs = Date.now() - startedAt;

    if (response.status < 200 || response.status >= 300) {
      const detail = extractRemoteErrorMessage(response.body);
      let message: string;
      if (response.status === 401 || response.status === 403) {
        message = `认证失败（HTTP ${response.status}）：请检查 DeepSeek API Key 是否正确`;
      } else if (response.status === 402) {
        message = '账户余额不足（HTTP 402）：请前往 DeepSeek 控制台充值后重试';
      } else if (response.status === 404) {
        message = `接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「${model}」`;
      } else if (response.status === 429) {
        message = '触发接口限流（HTTP 429）：请稍后再试';
      } else {
        message = `DeepSeek 接口返回错误（HTTP ${response.status}）`;
      }
      if (detail) {
        message += `（${detail}）`;
      }
      return {
        ok: false,
        message,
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
    const latencyMs = Date.now() - startedAt;
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isTimeout =
      (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
      rawMsg.toLowerCase().includes('timeout');
    return {
      ok: false,
      message: isTimeout
        ? '连接 DeepSeek 超时，请检查网络连接或 Base URL 设置'
        : `无法连接 DeepSeek 服务：${rawMsg}`,
      model,
      baseUrl,
      latencyMs,
    };
  }
}
