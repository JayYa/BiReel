import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiRequestError, MALFORMED_RESPONSE_MESSAGE, createApiClient } from '../../src/client/api.js';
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
    res.end(JSON.stringify(body));
  });
  servers.push(server);
  const port = await listenOnFetchSafePort(server);
  return `http://127.0.0.1:${port}`;
}

describe('API client response validation', () => {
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
});
