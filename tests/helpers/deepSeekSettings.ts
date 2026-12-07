import { expect } from 'vitest';
import type { TestAppHarness } from './testEnv.js';

export async function saveDeepSeekKey(app: Pick<TestAppHarness, 'baseUrl'>, apiKey: string): Promise<void> {
  const res = await fetch(`${app.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deepseek: { apiKey, clearApiKey: !apiKey } }),
  });
  expect(res.status).toBe(200);
}
