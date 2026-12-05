import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createDeepSeekAdapter, normalizeDeepSeekConfig } from '../../src/server/deepseek.js';
import { systemClock } from '../../src/server/clock.js';
import { createDeepSeekStubServer, type DeepSeekStubServer } from '../helpers/testEnv.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';

const messages = [{ role: 'user' as const, content: '你好' }];
const neverAborted = new AbortController().signal;

describe('DeepSeek adapter complete()', () => {
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (stubs.length > 0) {
      await stubs.pop()?.close();
    }
    for (let srv = rawServers.pop(); srv !== undefined; srv = rawServers.pop()) {
      srv.closeAllConnections();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  async function adapterForRawServer(handler: http.RequestListener) {
    const server = http.createServer(handler);
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const config = normalizeDeepSeekConfig({ apiKey: 'sk-adapter', baseUrl: `http://127.0.0.1:${boundPort(server)}` });
    return createDeepSeekAdapter(config, { clock: systemClock });
  }

  async function adapterFor(baseUrl: string, responder?: Parameters<typeof createDeepSeekStubServer>[0]) {
    const stub = await createDeepSeekStubServer(responder);
    stubs.push(stub);
    const config = normalizeDeepSeekConfig({ apiKey: 'sk-adapter', baseUrl: baseUrl.replace('{stub}', stub.baseUrl) });
    return { stub, adapter: createDeepSeekAdapter(config, { clock: systemClock }) };
  }

  it('fails without retry on key, balance and model errors, using the translation wording', async () => {
    const cases = [
      [401, 'DeepSeek 认证失败（HTTP 401）：请前往「设置」页检查 DeepSeek API Key 是否正确（Invalid key）'],
      [402, 'DeepSeek 账户余额不足（HTTP 402）：请充值后重试翻译（Invalid key）'],
      [404, 'DeepSeek 接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「deepseek-flash」（Invalid key）'],
    ] as const;
    for (const [status, message] of cases) {
      const { adapter } = await adapterFor('{stub}', () => ({ status, body: { error: { message: 'Invalid key' } } }));
      await expect(adapter.complete(messages, { timeoutMs: 3000, signal: neverAborted })).rejects.toMatchObject({
        message,
        retryable: false,
      });
    }
  });

  it('marks rate limits, temporary server errors and timeouts as retryable', async () => {
    const cases = [
      [429, 'DeepSeek 接口触发限流（HTTP 429），已自动重试仍失败，请稍后重试翻译'],
      [503, 'DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败'],
    ] as const;
    for (const [status, message] of cases) {
      const { adapter } = await adapterFor('{stub}', () => ({ status, body: {} }));
      await expect(adapter.complete(messages, { timeoutMs: 3000, signal: neverAborted })).rejects.toMatchObject({
        message,
        retryable: true,
      });
    }

    const hanging = await adapterForRawServer(() => {});
    await expect(hanging.complete(messages, { timeoutMs: 200, signal: neverAborted })).rejects.toMatchObject({
      message: 'DeepSeek 翻译请求超时（已自动重试），请检查网络连接后重试翻译',
      retryable: true,
    });
  });

  it('applies the timeout each caller passes, so a 120-second Pre-analysis request outlasts a reply a shorter limit cuts off', async () => {
    const shortLimitExpired = Promise.withResolvers<void>();
    const slowReply = await adapterForRawServer((_req, res) => {
      shortLimitExpired.promise.then(
        () => {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"summary":"慢"}' } }] }));
        },
        () => res.destroy(),
      );
    });

    const longRequest = slowReply.complete(messages, { timeoutMs: 120_000, signal: neverAborted });
    await expect(slowReply.complete(messages, { timeoutMs: 100, signal: neverAborted })).rejects.toMatchObject({
      retryable: true,
    });
    shortLimitExpired.resolve();
    await expect(longRequest).resolves.toBe('{"summary":"慢"}');
  });

  it('rejects with a retryable error instead of hanging when the response closes early', async () => {
    const adapter = await adapterForRawServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '500' });
      res.write('{"partial": true');
      setTimeout(() => res.destroy(), 20);
    });
    await expect(adapter.complete(messages, { timeoutMs: 3000, signal: neverAborted })).rejects.toMatchObject({
      retryable: true,
    });
  });

  it('aborts the in-flight request with an AbortError as soon as the signal fires', async () => {
    const controller = new AbortController();
    let requestClosed = false;
    const adapter = await adapterForRawServer((req) => {
      req.on('close', () => {
        requestClosed = true;
      });
      controller.abort();
    });
    await expect(adapter.complete(messages, { timeoutMs: 5000, signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect.poll(() => requestClosed).toBe(true);
  });
});
