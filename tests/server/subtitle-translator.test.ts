import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { SubtitleCue } from '../../src/server/subtitlePipeline.js';
import { translateSubtitleCues } from '../../src/server/subtitleTranslator.js';
import { createDeepSeekStubServer, type DeepSeekStubServer } from '../helpers/testEnv.js';

function makeCues(count: number): SubtitleCue[] {
  return Array.from({ length: count }, (_, idx) => ({
    index: idx + 1,
    startMs: idx * 2000,
    endMs: (idx + 1) * 2000,
    text: `Sentence number ${idx + 1}.`,
  }));
}

function extractTargetIndicesFromPrompt(bodyJson: unknown): number[] {
  const payload = bodyJson as { messages?: Array<{ role: string; content: string }> };
  const userMsg = payload.messages?.find((m) => m.role === 'user')?.content ?? '';
  const marker = 'TARGET_CUES_JSON:';
  const markerIdx = userMsg.indexOf(marker);
  if (markerIdx === -1) {
    return [];
  }
  const jsonPart = userMsg.slice(markerIdx + marker.length).trim();
  const parsed = JSON.parse(jsonPart) as Array<{ index: number; text: string }>;
  return parsed.map((item) => item.index);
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
      await stubs.pop()!.close();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop()!;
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
      model: string;
      thinking?: { type: string };
      authorization?: string;
    }> = [];

    const server = http.createServer((req, res) => {
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', async () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          model: string;
          thinking?: { type: string };
          messages: Array<{ role: string; content: string }>;
        };
        observedRequests.push({
          model: body.model,
          thinking: body.thinking,
          authorization: req.headers.authorization,
        });

        const userContent = body.messages.find((m) => m.role === 'user')?.content ?? '';
        observedUserMessages.push(userContent);

        const indices = extractTargetIndicesFromPrompt(body);
        const translations = indices.map((index) => ({
          index,
          text: `中文第 ${index} 句`,
        }));

        // Deterministically hold the first two concurrent requests until both are in flight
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
      });
    });
    rawServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const progressUpdates: Array<{ completedCues: number; totalCues: number }> = [];
    let result;
    try {
      result = await translateSubtitleCues({
        cues: makeCues(10),
        sourceLanguage: '英语 (en)',
        config: {
          apiKey: 'sk-translator-key',
          baseUrl: `http://127.0.0.1:${port}`,
          model: 'deepseek-flash',
        },
        batchSize: 3,
        batchConcurrency: 2,
        contextSize: 2,
        retryBaseDelayMs: 5,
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
    expect(result[0]!.translation).toBe('中文第 1 句');
    expect(result[9]!.translation).toBe('中文第 10 句');
    expect(maxActiveRequests).toBeLessThanOrEqual(2);
    expect(maxActiveRequests).toBe(2);

    // Batch 2 (cues 4..6) must include previous context (cues 2..3) and lookahead context (cues 7..8)
    const batch2Prompt = observedUserMessages.find((msg) => msg.includes('"index":4'))!;
    expect(batch2Prompt).toContain('Sentence number 2.');
    expect(batch2Prompt).toContain('Sentence number 3.');
    expect(batch2Prompt).toContain('Sentence number 7.');

    // Progress reaches 10 / 10
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({
      completedCues: 10,
      totalCues: 10,
    });
  });

  it('automatically retries a single failed batch on 429 rate-limit and malformed/missing index JSON', async () => {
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
          // Missing cue index 5 -> strict alignment validation must reject and retry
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

    const result = await translateSubtitleCues({
      cues: makeCues(6),
      sourceLanguage: 'en',
      config: {
        apiKey: 'sk-retry-test',
        baseUrl: `${stub.baseUrl}/v1`,
        model: 'custom-deepseek-model',
      },
      batchSize: 3,
      batchConcurrency: 2,
      maxBatchRetries: 3,
      retryBaseDelayMs: 5,
    });

    expect(batch2Attempts).toBe(3);
    expect(result.map((c) => c.translation)).toEqual([
      '中文 1',
      '中文 2',
      '中文 3',
      '中文 4',
      '中文 5',
      '中文 6',
    ]);
    // Verify custom baseUrl /v1 and custom model were respected
    expect(stub.requests[0]!.url).toBe('/v1/chat/completions');
    expect(stub.requests[0]!.bodyJson).toMatchObject({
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
        config: {
          apiKey: 'sk-bad',
          baseUrl: authStub.baseUrl,
          model: 'deepseek-flash',
        },
        batchSize: 2,
        maxBatchRetries: 3,
        retryBaseDelayMs: 5,
      }),
    ).rejects.toThrow(/401|认证失败/);
    expect(authStub.requests).toHaveLength(1);

    // AbortSignal test against a hanging server
    const requestArrived = createDeferred<void>();
    const hangServer = http.createServer((_req, _res) => {
      requestArrived.resolve();
      // Intentionally never respond
    });
    rawServers.push(hangServer);
    await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', () => resolve()));
    const hangPort = (hangServer.address() as AddressInfo).port;

    const controller = new AbortController();
    void requestArrived.promise.then(() => controller.abort());

    await expect(
      translateSubtitleCues({
        cues: makeCues(2),
        sourceLanguage: 'en',
        config: {
          apiKey: 'sk-abort',
          baseUrl: `http://127.0.0.1:${hangPort}`,
          model: 'deepseek-flash',
        },
        batchSize: 2,
        requestTimeoutMs: 5000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
