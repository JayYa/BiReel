import { afterEach, describe, expect, it } from 'vitest';
import { FolderPickerUnavailableError } from '../../src/server/folderPicker.js';
import {
  isApiErrorResponse,
  isDeepSeekTestResponse,
  isHealthResponse,
  isPickFolderResponse,
} from '../../src/shared/payloadGuards.js';
import { readJson, required } from '../helpers/narrow.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';

describe('POST /api/settings/pick-folder', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  it('invokes Windows native folder picker via hostAdapter with current defaultDownloadDir', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async pickFolder() {
          return 'D:\\Media\\BiReelVideos';
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings/pick-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const body = await readJson(res, isPickFolderResponse);
    expect(body).toEqual({
      cancelled: false,
      path: 'D:\\Media\\BiReelVideos',
    });
    expect(app.hostCalls.pickFolderInitialDirs).toEqual([app.defaultDownloadDir]);
  });

  it('returns cancelled=true when user cancels folder picker', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async pickFolder() {
          return null;
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings/pick-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initialDir: 'C:\\Users\\Demo' }),
    });

    expect(res.status).toBe(200);
    const body = await readJson(res, isPickFolderResponse);
    expect(body).toEqual({
      cancelled: true,
      path: null,
    });
    expect(app.hostCalls.pickFolderInitialDirs).toEqual(['C:\\Users\\Demo']);
  });
  it('returns FOLDER_PICKER_UNAVAILABLE with a manual-entry hint when no picker exists', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async pickFolder() {
          throw new FolderPickerUnavailableError();
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings/pick-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(503);
    const body = await readJson(res, isApiErrorResponse);
    expect(body.code).toBe('FOLDER_PICKER_UNAVAILABLE');
    expect(body.error).toContain('请手动输入路径');
  });

  it('reports folder picker availability in the health check', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          return { available: false, tool: null };
        },
      },
    });
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/health`);
    const body = await readJson(res, isHealthResponse);
    expect(body.folderPicker).toEqual({ available: false, tool: null });
  });
});

describe('POST /api/settings/deepseek/test', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (stubs.length > 0) {
      await stubs.pop()?.close();
    }
  });

  it('calls saved DeepSeek endpoint with deepseek-flash and thinking disabled', async () => {
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    const app = await createTestApp();
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: {
          apiKey: 'sk-test-valid-key',
          baseUrl: stub.baseUrl,
        },
      }),
    });

    const res = await fetch(`${app.baseUrl}/api/settings/deepseek/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const body = await readJson(res, isDeepSeekTestResponse);
    expect(body.ok).toBe(true);
    expect(body.model).toBe('deepseek-flash');
    expect(body.latencyMs).toBeGreaterThanOrEqual(0);

    expect(stub.requests).toHaveLength(1);
    const req = required(stub.requests[0], 'DeepSeek request');
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/chat/completions');
    expect(req.headers.authorization).toBe('Bearer sk-test-valid-key');
    expect(req.bodyJson).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
    });
  });

  it('normalizes baseUrl with /v1 suffix and allows testing unsaved form overrides', async () => {
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    const app = await createTestApp();
    harnesses.push(app);

    const res = await fetch(`${app.baseUrl}/api/settings/deepseek/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'sk-unsaved-preview-key',
        baseUrl: `${stub.baseUrl}/v1/`,
        model: 'deepseek-chat',
      }),
    });

    expect(res.status).toBe(200);
    const body = await readJson(res, isDeepSeekTestResponse);
    expect(body.ok).toBe(true);
    expect(body.model).toBe('deepseek-chat');

    expect(stub.requests).toHaveLength(1);
    const req = required(stub.requests[0], 'DeepSeek request');
    expect(req.url).toBe('/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer sk-unsaved-preview-key');
    expect(req.bodyJson).toMatchObject({
      model: 'deepseek-chat',
      thinking: { type: 'disabled' },
    });
  });

  it('returns ok=false with a clear Chinese error when API key is missing or rejected by DeepSeek', async () => {
    const stub = await createDeepSeekStubServer(() => ({
      status: 401,
      body: { error: { message: 'Authentication Fails' } },
    }));
    stubs.push(stub);

    const app = await createTestApp();
    harnesses.push(app);

    const missingRes = await fetch(`${app.baseUrl}/api/settings/deepseek/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: stub.baseUrl }),
    });
    expect(missingRes.status).toBe(200);
    const missingBody = await readJson(missingRes, isDeepSeekTestResponse);
    expect(missingBody.ok).toBe(false);
    expect(missingBody.message).toContain('API Key');
    expect(stub.requests).toHaveLength(0);

    const authRes = await fetch(`${app.baseUrl}/api/settings/deepseek/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'sk-bad-key', baseUrl: stub.baseUrl }),
    });
    expect(authRes.status).toBe(200);
    const authBody = await readJson(authRes, isDeepSeekTestResponse);
    expect(authBody.ok).toBe(false);
    expect(authBody.message).toContain('401');
  });
});
