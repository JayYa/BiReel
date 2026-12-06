import { expect } from 'vitest';
import { isHealthResponse } from '../../src/shared/payloadGuards.js';
import type { HealthResponse } from '../../src/shared/types.js';
import { readJson } from './narrow.js';
import type { TestAppHarness } from './testEnv.js';

export async function fetchHealth(app: TestAppHarness, query = ''): Promise<HealthResponse> {
  const res = await fetch(`${app.baseUrl}/api/health${query}`);
  expect(res.status).toBe(200);
  return readJson(res, isHealthResponse);
}
