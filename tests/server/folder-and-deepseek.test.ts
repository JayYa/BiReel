import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderPickerUnavailableError } from '../../src/server/folderPicker.js';
import {
  isApiErrorResponse,
  isDeepSeekTestResponse,
  isFolderPickerAvailability,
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
  it('tells the user to type the path by hand when no folder picker exists', async () => {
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

    expect((await readJson(res, isApiErrorResponse)).error).toContain('请手动输入路径');
  });
});

describe('GET /api/settings/folder-picker', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function fetchFolderPicker(app: TestAppHarness) {
    const res = await fetch(`${app.baseUrl}/api/settings/folder-picker`);
    expect(res.status).toBe(200);
    return readJson(res, isFolderPickerAvailability);
  }

  it('reports the folder picker tool when one is available', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          return { available: true, tool: 'zenity' };
        },
      },
    });
    harnesses.push(app);

    expect(await fetchFolderPicker(app)).toEqual({ available: true, tool: 'zenity' });
  });

  it('reports the folder picker unavailable when no tool exists', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          return { available: false, tool: null };
        },
      },
    });
    harnesses.push(app);

    expect(await fetchFolderPicker(app)).toEqual({ available: false, tool: null });
  });

  it('reports the folder picker unavailable when its check rejects', async () => {
    const app = await createTestApp({
      hostOverrides: {
        async checkFolderPicker() {
          throw new Error('spawn which EACCES');
        },
      },
    });
    harnesses.push(app);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await fetchFolderPicker(app)).toEqual({ available: false, tool: null });
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*spawn which EACCES/);
  });

  it('reports the folder picker unavailable when its check throws synchronously', async () => {
    const app = await createTestApp({
      hostOverrides: {
        checkFolderPicker() {
          throw new Error('sync folder picker failure');
        },
      },
    });
    harnesses.push(app);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await fetchFolderPicker(app)).toEqual({ available: false, tool: null });
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*sync folder picker failure/);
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

  async function testConnection(app: TestAppHarness, body: Record<string, string>) {
    const res = await fetch(`${app.baseUrl}/api/settings/deepseek/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return readJson(res, isDeepSeekTestResponse);
  }

  it('returns a failed result with the reason when the unsaved Base URL is invalid', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const invalid = await testConnection(app, { apiKey: 'sk-key', baseUrl: ' not-a-valid-url/ ', model: ' ' });
    expect(invalid).toMatchObject({ ok: false, baseUrl: 'not-a-valid-url', model: 'deepseek-flash', latencyMs: 0 });
    expect(invalid.message).toContain('格式不正确');

    for (const [raw, shown] of [
      ['/', '/'],
      ['  ///  ', '///'],
    ] as const) {
      const slashOnly = await testConnection(app, { apiKey: 'sk-key', baseUrl: raw, model: ' ' });
      expect(slashOnly).toMatchObject({ ok: false, baseUrl: shown, model: 'deepseek-flash', latencyMs: 0 });
      expect(slashOnly.message).toContain('格式不正确');
    }

    const ftp = await testConnection(app, { apiKey: 'sk-key', baseUrl: 'ftp://example.com' });
    expect(ftp.ok).toBe(false);
    expect(ftp.message).toContain('仅支持 http:// 或 https://');
  });

  it('asks for an API Key before judging the Base URL when both are missing or wrong', async () => {
    const app = await createTestApp();
    harnesses.push(app);

    const result = await testConnection(app, { baseUrl: 'not-a-valid-url' });
    expect(result).toMatchObject({
      ok: false,
      message: '请先填写或保存 DeepSeek API Key 后再进行连通性测试',
      latencyMs: 0,
    });
  });

  it('requests the same completions URL for a saved Base URL that already ends in /chat/completions', async () => {
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);
    const app = await createTestApp();
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-saved', baseUrl: `${stub.baseUrl}/chat/completions/` } }),
    });

    expect((await testConnection(app, {})).ok).toBe(true);
    expect(stub.requests.map((r) => r.url)).toEqual(['/chat/completions']);
  });

  it('explains key, balance, model, rate limit and server errors in the test-connection wording', async () => {
    let status = 0;
    const stub = await createDeepSeekStubServer(() => ({ status, body: { error: { message: 'detail' } } }));
    stubs.push(stub);
    const app = await createTestApp();
    harnesses.push(app);

    const cases = [
      [401, '认证失败（HTTP 401）：请检查 DeepSeek API Key 是否正确（detail）'],
      [402, '账户余额不足（HTTP 402）：请前往 DeepSeek 控制台充值后重试（detail）'],
      [404, '接口或模型不存在（HTTP 404）：请检查 Base URL 与模型名「deepseek-chat」（detail）'],
      [429, '触发接口限流（HTTP 429）：请稍后再试（detail）'],
      [500, 'DeepSeek 接口返回错误（HTTP 500）（detail）'],
    ] as const;
    for (const [nextStatus, message] of cases) {
      status = nextStatus;
      const result = await testConnection(app, { apiKey: 'sk-key', baseUrl: stub.baseUrl, model: 'deepseek-chat' });
      expect(result).toMatchObject({ ok: false, message, model: 'deepseek-chat', baseUrl: stub.baseUrl });
    }
  });
});
