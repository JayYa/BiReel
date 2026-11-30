import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';

interface RawResponse {
  status: number;
  body: unknown;
}

function rawRequest(
  baseUrl: string,
  options: { method: string; path: string; headers: Record<string, string>; body?: unknown },
): Promise<RawResponse> {
  const target = new URL(options.path, baseUrl);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname,
        method: options.method,
        headers: {
          ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : undefined });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

describe('requests from outside BiReel cannot reach the API', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) {
      await harness.cleanup();
    }
    for (const stub of stubs.splice(0)) {
      await stub.close();
    }
  });

  async function appWithSavedKey(): Promise<TestAppHarness> {
    const app = await createTestApp();
    harnesses.push(app);
    await app.app.settingsStore.update({ deepseek: { apiKey: 'sk-saved-secret-key' } });
    return app;
  }

  it('a DNS-rebound hostname cannot send the saved API key to an attacker server', async () => {
    const app = await appWithSavedKey();
    const attacker = await createDeepSeekStubServer();
    stubs.push(attacker);
    const port = new URL(app.baseUrl).port;

    const res = await rawRequest(app.baseUrl, {
      method: 'POST',
      path: '/api/settings/deepseek/test',
      headers: { Host: `attacker.example:${port}`, Origin: `http://attacker.example:${port}` },
      body: { baseUrl: attacker.baseUrl },
    });

    expect(res.status).toBe(403);
    expect(attacker.requests).toHaveLength(0);
  });

  it('a DNS-rebound hostname cannot read settings', async () => {
    const app = await appWithSavedKey();
    const port = new URL(app.baseUrl).port;

    const res = await rawRequest(app.baseUrl, {
      method: 'GET',
      path: '/api/settings',
      headers: { Host: `attacker.example:${port}` },
    });

    expect(res.status).toBe(403);
  });

  it('a cross-site page cannot change settings', async () => {
    const app = await appWithSavedKey();

    const res = await rawRequest(app.baseUrl, {
      method: 'PUT',
      path: '/api/settings',
      headers: { Origin: 'https://attacker.example' },
      body: { deepseek: { baseUrl: 'https://attacker.example' } },
    });

    expect(res.status).toBe(403);
    const settings = await app.app.settingsStore.getPublicSettings();
    expect(settings.deepseek.baseUrl).not.toBe('https://attacker.example');
  });

  it('the Vite dev page on another loopback port can still change settings via localhost', async () => {
    const app = await appWithSavedKey();
    const port = new URL(app.baseUrl).port;

    const res = await rawRequest(app.baseUrl, {
      method: 'PUT',
      path: '/api/settings',
      headers: { Host: `localhost:${port}`, Origin: 'http://localhost:5173' },
      body: { deepseek: { model: 'deepseek-chat' } },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deepseek: { model: 'deepseek-chat' } });
  });
});
