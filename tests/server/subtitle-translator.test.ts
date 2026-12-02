import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { isRecord } from '../../src/shared/guards.js';
import type { SubtitleCue } from '../../src/server/subtitlePipeline.js';
import { translateSubtitleCues } from '../../src/server/subtitleTranslator.js';
import { createDeepSeekStubServer, type DeepSeekStubServer } from '../helpers/testEnv.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { extractTargetCues, extractUserMessage } from '../helpers/lifecycleJobs.js';
import { parseJson, required } from '../helpers/narrow.js';
import { systemClock } from '../../src/server/clock.js';
import { createDeepSeekAdapter, normalizeDeepSeekConfig } from '../../src/server/deepseek.js';
import type { DeepSeekConfig } from '../../src/shared/types.js';
import { createFakeClock } from '../helpers/fakeClock.js';

function makeCues(count: number): SubtitleCue[] {
  return Array.from({ length: count }, (_, idx) => ({
    index: idx + 1,
    startMs: idx * 2000,
    endMs: (idx + 1) * 2000,
    text: `Sentence number ${idx + 1}.`,
  }));
}

function deepSeekAdapter(config: DeepSeekConfig) {
  return createDeepSeekAdapter(normalizeDeepSeekConfig(config), { clock: systemClock });
}

function extractTargetIndicesFromPrompt(bodyJson: unknown): number[] {
  return extractTargetCues(bodyJson).map((item) => item.index);
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('DeepSeek batched subtitle translator', () => {
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (stubs.length > 0) {
      await stubs.pop()?.close();
    }
    for (let srv = rawServers.pop(); srv !== undefined; srv = rawServers.pop()) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('sends deepseek-flash with thinking disabled, includes sliding context, respects bounded concurrency, and aligns cue indices', async () => {
    let activeRequests = 0;
    let maxActiveRequests = 0;
    let heldCount = 0;
    const releaseFirstTwo = createDeferred<void>();
    const observedUserMessages: string[] = [];
    const observedRequests: Array<{
      model: unknown;
      thinking: unknown;
      authorization?: string;
    }> = [];

    const server = http.createServer((req, res) => {
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on(
        'end',
        () =>
          void (async () => {
            const body = parseJson(Buffer.concat(chunks).toString('utf8'), isRecord, 'DeepSeek request body');
            observedRequests.push({
              model: body.model,
              thinking: body.thinking,
              authorization: req.headers.authorization,
            });

            const userContent = extractUserMessage(body);
            observedUserMessages.push(userContent);

            const indices = extractTargetIndicesFromPrompt(body);
            const translations = indices.map((index) => ({
              index,
              text: `中文第 ${index} 句`,
            }));

            if (heldCount < 2) {
              heldCount += 1;
              if (heldCount === 2) {
                releaseFirstTwo.resolve();
              }
              await releaseFirstTwo.promise;
            }

            activeRequests -= 1;
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify({
                id: 'chatcmpl-batch',
                choices: [
                  {
                    index: 0,
                    message: {
                      role: 'assistant',
                      content: JSON.stringify({ translations }),
                    },
                  },
                ],
              }),
            );
          })(),
      );
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const port = boundPort(server);

    const progressUpdates: Array<{ completedCues: number; totalCues: number }> = [];
    let result;
    try {
      result = await translateSubtitleCues({
        cues: makeCues(10),
        sourceLanguage: '英语 (en)',
        deepSeek: deepSeekAdapter({
          apiKey: 'sk-translator-key',
          baseUrl: `http://127.0.0.1:${port}`,
          model: 'deepseek-flash',
        }),
        batchSize: 3,
        batchConcurrency: 2,
        contextSize: 2,
        clock: systemClock,
        onProgress(progress) {
          progressUpdates.push({ ...progress });
        },
      });
    } finally {
      releaseFirstTwo.resolve();
    }

    expect(observedRequests.length).toBeGreaterThan(0);
    for (const observed of observedRequests) {
      expect(observed.model).toBe('deepseek-flash');
      expect(observed.thinking).toEqual({ type: 'disabled' });
      expect(observed.authorization).toBe('Bearer sk-translator-key');
    }

    expect(result).toHaveLength(10);
    expect(result.map((c) => c.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(result[0]?.translation).toBe('中文第 1 句');
    expect(result[9]?.translation).toBe('中文第 10 句');
    expect(maxActiveRequests).toBeLessThanOrEqual(2);
    expect(maxActiveRequests).toBe(2);

    const batch2Prompt = required(
      observedUserMessages.find((msg) => msg.includes('"index":4')),
      'batch 2 prompt',
    );
    expect(batch2Prompt).toContain('Sentence number 2.');
    expect(batch2Prompt).toContain('Sentence number 3.');
    expect(batch2Prompt).toContain('Sentence number 7.');

    expect(progressUpdates[progressUpdates.length - 1]).toEqual({
      completedCues: 10,
      totalCues: 10,
    });
  });

  it('retries a single failed batch on 429 and on malformed JSON, backing off 600 ms then 1200 ms', async () => {
    let batch2Attempts = 0;

    const stub = await createDeepSeekStubServer((req) => {
      const indices = extractTargetIndicesFromPrompt(req.bodyJson);
      if (indices.includes(4)) {
        batch2Attempts += 1;
        if (batch2Attempts === 1) {
          return {
            status: 429,
            body: { error: { message: 'Rate limit exceeded' } },
          };
        }
        if (batch2Attempts === 2) {
          return {
            status: 200,
            body: {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      translations: [{ index: 4, text: '中文 4' }],
                    }),
                  },
                },
              ],
            },
          };
        }
      }

      return {
        status: 200,
        body: {
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  translations: indices.map((index) => ({ index, text: `中文 ${index}` })),
                }),
              },
            },
          ],
        },
      };
    });
    stubs.push(stub);

    const clock = createFakeClock();
    const translation = translateSubtitleCues({
      cues: makeCues(6),
      sourceLanguage: 'en',
      deepSeek: deepSeekAdapter({
        apiKey: 'sk-retry-test',
        baseUrl: `${stub.baseUrl}/v1`,
        model: 'custom-deepseek-model',
      }),
      batchSize: 3,
      batchConcurrency: 2,
      maxBatchRetries: 3,
      clock,
    });

    await clock.waitForTimer(600);
    expect(batch2Attempts).toBe(1);
    await clock.advance(600);
    await clock.waitForTimer(1200);
    expect(batch2Attempts).toBe(2);
    await clock.advance(1200);
    const result = await translation;

    expect(batch2Attempts).toBe(3);
    expect(result.map((c) => c.translation)).toEqual(['中文 1', '中文 2', '中文 3', '中文 4', '中文 5', '中文 6']);
    const request = required(stub.requests[0], 'DeepSeek request');
    expect(request.url).toBe('/v1/chat/completions');
    expect(request.bodyJson).toMatchObject({
      model: 'custom-deepseek-model',
      thinking: { type: 'disabled' },
    });
  });

  it('fails fast on 401 auth errors without wasting retries and aborts promptly when AbortSignal fires', async () => {
    const authStub = await createDeepSeekStubServer(() => ({
      status: 401,
      body: { error: { message: 'Invalid API key' } },
    }));
    stubs.push(authStub);

    await expect(
      translateSubtitleCues({
        cues: makeCues(2),
        sourceLanguage: 'en',
        deepSeek: deepSeekAdapter({
          apiKey: 'sk-bad',
          baseUrl: authStub.baseUrl,
          model: 'deepseek-flash',
        }),
        batchSize: 2,
        maxBatchRetries: 3,
        clock: systemClock,
      }),
    ).rejects.toThrow(/401|认证失败/);
    expect(authStub.requests).toHaveLength(1);

    const requestArrived = createDeferred<void>();
    const hangServer = http.createServer((_req, _res) => {
      requestArrived.resolve();
    });
    rawServers.push(hangServer);
    await listenOnFetchSafePort(hangServer);
    const hangPort = boundPort(hangServer);

    const controller = new AbortController();
    requestArrived.promise.then(() => controller.abort()).catch(() => undefined);

    await expect(
      translateSubtitleCues({
        cues: makeCues(2),
        sourceLanguage: 'en',
        deepSeek: deepSeekAdapter({
          apiKey: 'sk-abort',
          baseUrl: `http://127.0.0.1:${hangPort}`,
          model: 'deepseek-flash',
        }),
        batchSize: 2,
        requestTimeoutMs: 5000,
        clock: systemClock,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('retries a batch that keeps hitting temporary server errors, then fails with the "已自动重试仍失败" wording', async () => {
    const stub = await createDeepSeekStubServer(() => ({ status: 503, body: {} }));
    stubs.push(stub);

    const clock = createFakeClock();
    const translation = translateSubtitleCues({
      cues: makeCues(2),
      sourceLanguage: 'en',
      deepSeek: deepSeekAdapter({ apiKey: 'sk-503', baseUrl: stub.baseUrl, model: 'deepseek-flash' }),
      batchSize: 2,
      maxBatchRetries: 2,
      clock,
    });
    const outcome = translation.catch((err: unknown) => err);

    await clock.waitForTimer(600);
    await clock.advance(600);
    await clock.waitForTimer(1200);
    await clock.advance(1200);
    expect(await outcome).toMatchObject({ message: 'DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败' });
    expect(stub.requests).toHaveLength(3);
  });
});
