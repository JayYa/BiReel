import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { makeSourceVideo } from '../helpers/translationJobs.js';

const harnesses: TestAppHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.cleanup();
  }
});

describe('creating a Job', () => {
  it('rejects a Source Video with malformed Video Qualities and records no Job', async () => {
    const harness = await createTestApp();
    harnesses.push(harness);

    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: { ...makeSourceVideo(), qualities: 'not-a-list' },
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });

    expect(res.status).toBe(400);
    expect(await readJson(res, isApiErrorResponse)).toEqual({
      error: '视频信息不完整，请重新解析链接。',
      code: 'INVALID_SOURCE_VIDEO',
    });
    const { jobs } = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(jobs).toEqual([]);
  });
});
