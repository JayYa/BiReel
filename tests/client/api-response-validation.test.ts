import { EventSource } from 'eventsource';
import { makeJob } from '../helpers/fakeAppStoreApi.js';
import type { AppSseEvent } from '../../src/shared/types.js';
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApiRequestError,
  MALFORMED_RESPONSE_MESSAGE,
  createApiClient,
  errorMessage,
  errorNotice,
} from '../../src/client/api.js';
import { isApiErrorResponse } from '../../src/shared/payloadGuards.js';
import { listenOnFetchSafePort } from '../helpers/ports.js';

const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  }
});

async function startStubServer(status: number, body: unknown): Promise<string> {
  const server = http.createServer((_req, res) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  servers.push(server);
  const port = await listenOnFetchSafePort(server);
  return `http://127.0.0.1:${port}`;
}

describe('BiReel API client', () => {
  it('rejects a Job list whose Jobs are missing fields instead of handing them to the UI', async () => {
    const baseUrl = await startStubServer(200, { jobs: [{ id: 'job-1' }], revision: 1 });

    const result = createApiClient(baseUrl).fetchJobs();

    await expect(result).rejects.toBeInstanceOf(ApiRequestError);
    await expect(result).rejects.toThrow(MALFORMED_RESPONSE_MESSAGE);
  });

  it('keeps the server error message but drops a malformed yt-dlp failure', async () => {
    const baseUrl = await startStubServer(502, { error: '解析失败', failure: { kind: 'not-a-kind' } });

    const error: unknown = await createApiClient(baseUrl)
      .createJob({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ message: '解析失败', failure: undefined });
  });

  it('treats an error code it does not know as no code, not as a malformed response', async () => {
    const body = { error: '新版服务端的错误', code: 'SOME_FUTURE_CODE' };
    const baseUrl = await startStubServer(409, body);

    const error: unknown = await createApiClient(baseUrl)
      .fetchJobs()
      .catch((err: unknown) => err);

    expect(isApiErrorResponse(body)).toBe(true);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ message: '新版服务端的错误', code: undefined });
  });

  it.each([
    [200, MALFORMED_RESPONSE_MESSAGE],
    [502, '请求失败（HTTP 502）'],
  ] as const)('reports a readable error for a non-JSON HTTP %i response', async (status, message) => {
    const result = createApiClient(await startStubServer(status, '<html>')).fetchJobs();
    await expect(result).rejects.toBeInstanceOf(ApiRequestError);
    await expect(result).rejects.toThrow(message);
  });

  it('trims errors and preserves the settings action when a message is blank', () => {
    expect(errorMessage(new Error('  失败  '), '备用')).toBe('失败');
    expect(errorMessage(new Error('  '), '备用')).toBe('备用');
    expect(errorNotice(new Error('  '), '备用').message).toBe('备用');
    expect(errorNotice(new ApiRequestError('  ', { code: 'MISSING_DEEPSEEK_API_KEY' }), '备用')).toEqual({
      message: '备用',
      needsSettingsFix: true,
    });
  });

  it('delivers validated Job and Tool Update events until the subscription closes', async () => {
    const events: AppSseEvent[] = [
      { type: 'snapshot', jobs: [], revision: 1 },
      { type: 'job_updated', job: makeJob('j', 'downloading', 2) },
      { type: 'job_deleted', jobId: 'j' },
      { type: 'tool_update', update: null },
    ];
    const closed = Promise.withResolvers<void>();
    const server = http.createServer((req, res) => {
      if (req.url !== '/api/events') {
        res.writeHead(404).end();
        return;
      }
      res.on('close', () => closed.resolve());
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: snapshot\ndata: {\n\nevent: job_updated\ndata: {"type":"job_updated"}\n\n');
      for (const event of events) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    });
    servers.push(server);
    const port = await listenOnFetchSafePort(server);
    const received: AppSseEvent[] = [];
    const api = createApiClient('http://127.0.0.1:' + port + '/', { EventSource });
    const unsubscribe = api.subscribeToEvents((event) => received.push(event));
    try {
      await expect.poll(() => received).toEqual(events);
    } finally {
      unsubscribe();
    }
    await closed.promise;
  });
});
