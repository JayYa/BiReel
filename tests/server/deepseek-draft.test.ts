import { afterEach, describe, expect, it } from 'vitest';
import { isDeepSeekTestResponse, isPublicSettings } from '../../src/shared/payloadGuards.js';
import { readJson, required } from '../helpers/narrow.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';

const STUB = '<stub>';

interface DraftCase {
  name: string;
  saved: Record<string, string>;
  draft: { apiKey: string; baseUrl: string; model: string };
  clearApiKey?: boolean;
  expected: { apiKey: string; apiKeyMasked: string; baseUrl: string; model: string; requestPath?: string };
}

const cases: DraftCase[] = [
  {
    name: 'an empty key falls back to the saved key',
    saved: { apiKey: 'sk-saved-key-1111', baseUrl: STUB, model: 'deepseek-chat' },
    draft: { apiKey: '', baseUrl: STUB, model: 'deepseek-chat' },
    expected: { apiKey: 'sk-saved-key-1111', apiKeyMasked: 'sk-s****1111', baseUrl: STUB, model: 'deepseek-chat' },
  },
  {
    name: 'clearing the saved key with an empty key leaves no key',
    saved: { apiKey: 'sk-saved-key-1111', baseUrl: STUB, model: 'deepseek-chat' },
    draft: { apiKey: '', baseUrl: STUB, model: 'deepseek-chat' },
    clearApiKey: true,
    expected: { apiKey: '', apiKeyMasked: '', baseUrl: STUB, model: 'deepseek-chat' },
  },
  {
    name: 'clearing the saved key while typing a new key uses the new key',
    saved: { apiKey: 'sk-saved-key-1111', baseUrl: STUB, model: 'deepseek-chat' },
    draft: { apiKey: 'sk-new-key-2222', baseUrl: STUB, model: 'deepseek-chat' },
    clearApiKey: true,
    expected: { apiKey: 'sk-new-key-2222', apiKeyMasked: 'sk-n****2222', baseUrl: STUB, model: 'deepseek-chat' },
  },
  {
    name: 'leading and trailing spaces are trimmed',
    saved: {},
    draft: { apiKey: '  sk-new-key-2222  ', baseUrl: `  ${STUB}/  `, model: '  deepseek-chat  ' },
    expected: { apiKey: 'sk-new-key-2222', apiKeyMasked: 'sk-n****2222', baseUrl: STUB, model: 'deepseek-chat' },
  },
  {
    name: 'a Base URL with a /v1/ suffix is normalized',
    saved: {},
    draft: { apiKey: 'sk-new-key-2222', baseUrl: `${STUB}/v1/`, model: 'deepseek-chat' },
    expected: {
      apiKey: 'sk-new-key-2222',
      apiKeyMasked: 'sk-n****2222',
      baseUrl: `${STUB}/v1`,
      model: 'deepseek-chat',
      requestPath: '/v1/chat/completions',
    },
  },
  {
    name: 'an empty model falls back to the default model, not the saved one',
    saved: { model: 'deepseek-chat' },
    draft: { apiKey: 'sk-new-key-2222', baseUrl: STUB, model: '' },
    expected: { apiKey: 'sk-new-key-2222', apiKeyMasked: 'sk-n****2222', baseUrl: STUB, model: 'deepseek-flash' },
  },
  {
    name: 'an empty Base URL and model fall back to the defaults, not the saved ones',
    saved: { baseUrl: STUB, model: 'deepseek-chat' },
    draft: { apiKey: '', baseUrl: '', model: ' ' },
    expected: { apiKey: '', apiKeyMasked: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
  },
];

function withStub(values: Record<string, string>, stubBaseUrl: string): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.replace(STUB, stubBaseUrl)]));
}

describe('DeepSeek draft resolution is the same for 测试连通性 and 保存设置', () => {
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

  async function setUp(testCase: DraftCase) {
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);
    const app = await createTestApp();
    harnesses.push(app);
    const saveRes = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: withStub(testCase.saved, stub.baseUrl) }),
    });
    expect(saveRes.status).toBe(200);
    return {
      app,
      stub,
      draft: { ...withStub(testCase.draft, stub.baseUrl), ...(testCase.clearApiKey ? { clearApiKey: true } : {}) },
      expected: {
        ...testCase.expected,
        baseUrl: testCase.expected.baseUrl.replace(STUB, stub.baseUrl),
      },
    };
  }

  it.each(cases)('测试连通性: $name', async (testCase) => {
    const { app, stub, draft, expected } = await setUp(testCase);

    const res = await fetch(`${app.baseUrl}/api/settings/deepseek/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    });
    expect(res.status).toBe(200);
    const result = await readJson(res, isDeepSeekTestResponse);
    expect(result).toMatchObject({ baseUrl: expected.baseUrl, model: expected.model });

    if (!expected.apiKey) {
      expect(result).toMatchObject({ ok: false, message: '请先填写或保存 DeepSeek API Key 后再进行连通性测试' });
      expect(stub.requests).toHaveLength(0);
      return;
    }
    expect(result.ok).toBe(true);
    expect(stub.requests).toHaveLength(1);
    const req = required(stub.requests[0], 'DeepSeek request');
    expect(req.url).toBe(expected.requestPath ?? '/chat/completions');
    expect(req.headers.authorization).toBe(`Bearer ${expected.apiKey}`);
    expect(req.bodyJson).toMatchObject({ model: expected.model });
  });

  it.each(cases)('保存设置: $name', async (testCase) => {
    const { app, draft, expected } = await setUp(testCase);

    const res = await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: draft }),
    });
    expect(res.status).toBe(200);
    const deepseek = {
      hasApiKey: expected.apiKey.length > 0,
      apiKeyMasked: expected.apiKeyMasked,
      baseUrl: expected.baseUrl,
      model: expected.model,
    };
    const saved = await readJson(res, isPublicSettings);
    expect(saved.deepseek).toEqual(deepseek);
    expect(saved.translationConfigured).toBe(deepseek.hasApiKey);

    await app.restart();
    const reread = await readJson(await fetch(`${app.baseUrl}/api/settings`), isPublicSettings);
    expect(reread.deepseek).toEqual(deepseek);
    expect(reread.translationConfigured).toBe(deepseek.hasApiKey);
  });
});
