import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse, isCustomTermsResponse } from '../../src/shared/payloadGuards.js';
import type { CustomTerm, CustomTermInput } from '../../src/shared/types.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const json = { 'Content-Type': 'application/json' };

interface Gate<T> {
  promise: Promise<T>;
  open: (value: T) => void;
  fail: (err: Error) => void;
}

function gate<T>(): Gate<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return { promise, open: resolve, fail: reject };
}

describe('Custom Terms lock during Pre-analysis', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
  });

  async function startApp(): Promise<TestAppHarness> {
    const app = await createTestApp();
    harnesses.push(app);
    return app;
  }

  function startPreAnalysis(app: TestAppHarness, title: string, additions: CustomTermInput[] = [], jobId = title) {
    const seen = gate<readonly CustomTerm[]>();
    const finish = gate<void>();
    const run = app.app.customTermsStore.readThenAppend({ jobId, videoTitle: title }, async (entries) => {
      seen.open(entries);
      await finish.promise;
      return additions;
    });
    return { seen: seen.promise, finish, run };
  }

  function add(app: TestAppHarness, version: number, source: string) {
    return fetch(`${app.baseUrl}/api/custom-terms`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ version, term: { source, target: '', note: '' } }),
    });
  }

  async function list(app: TestAppHarness) {
    const res = await fetch(`${app.baseUrl}/api/custom-terms`);
    return readJson(res, isCustomTermsResponse);
  }

  it('rejects edits with CUSTOM_TERMS_LOCKED naming the video while Pre-analysis holds the lock', async () => {
    const app = await startApp();
    expect((await list(app)).lockedByVideoTitle).toBeUndefined();

    const analysis = startPreAnalysis(app, 'GTC Keynote', [{ source: 'CUDA', target: '', note: '' }]);
    await analysis.seen;

    expect(await list(app)).toMatchObject({ version: 0, lockedByVideoTitle: 'GTC Keynote' });
    for (const res of [
      await add(app, 0, 'GPU'),
      await fetch(`${app.baseUrl}/api/custom-terms/x`, {
        method: 'PUT',
        headers: json,
        body: JSON.stringify({ version: 0, term: { source: 'GPU', target: '', note: '' } }),
      }),
      await fetch(`${app.baseUrl}/api/custom-terms/x`, {
        method: 'DELETE',
        headers: json,
        body: JSON.stringify({ version: 0 }),
      }),
    ]) {
      expect(res.status).toBe(423);
      const body = await readJson(res, isApiErrorResponse);
      expect(body.code).toBe('CUSTOM_TERMS_LOCKED');
      expect(body.error).toContain('GTC Keynote');
    }

    analysis.finish.open();
    await analysis.run;
    const after = await list(app);
    expect(after.lockedByVideoTitle).toBeUndefined();
    expect(after.entries.map((entry) => entry.source)).toEqual(['CUDA']);
    expect((await add(app, after.version, 'GPU')).status).toBe(200);
  });

  it('makes Pre-analysis wait for a save already in progress, so it reads the saved term', async () => {
    const app = await startApp();
    const store = app.app.customTermsStore;

    const saving = store.add(0, { source: 'GPU', target: '图形处理器', note: '' });
    const analysis = startPreAnalysis(app, 'GTC Keynote', [{ source: 'CUDA', target: '', note: '' }]);

    expect((await saving).version).toBe(1);
    expect((await analysis.seen).map((entry) => entry.source)).toEqual(['GPU']);
    analysis.finish.open();
    const entries = await analysis.run;
    expect(entries.map((entry) => entry.source)).toEqual(['GPU', 'CUDA']);
    expect((await store.list()).version).toBe(2);
  });

  it('releases the lock without writing when Pre-analysis fails, so editing works again', async () => {
    const app = await startApp();
    const analysis = startPreAnalysis(app, 'GTC Keynote', [{ source: 'CUDA', target: '', note: '' }]);
    await analysis.seen;

    analysis.finish.fail(new Error('DeepSeek 预分析失败'));
    await expect(analysis.run).rejects.toThrow('DeepSeek 预分析失败');

    const after = await list(app);
    expect(after).toEqual({ version: 0, entries: [] });
    expect((await add(app, 0, 'GPU')).status).toBe(200);
  });

  it('keeps the table locked until every queued Pre-analysis has finished', async () => {
    const app = await startApp();
    const first = startPreAnalysis(app, 'Video A');
    const second = startPreAnalysis(app, 'Video B');
    await first.seen;

    first.finish.open();
    await first.run;
    await second.seen;
    expect((await list(app)).lockedByVideoTitle).toBe('Video B');
    expect((await add(app, 0, 'GPU')).status).toBe(423);

    second.finish.open();
    await second.run;
    expect((await list(app)).lockedByVideoTitle).toBeUndefined();
  });

  it('keeps the table locked while a second job with the same video title still waits, after the first finishes', async () => {
    const app = await startApp();
    const first = startPreAnalysis(app, 'Same Title', [], 'job-a');
    const second = startPreAnalysis(app, 'Same Title', [], 'job-b');
    await first.seen;

    first.finish.open();
    await first.run;
    await second.seen;
    expect((await add(app, 0, 'GPU')).status).toBe(423);

    second.finish.open();
    await second.run;
    expect((await list(app)).lockedByVideoTitle).toBeUndefined();
    expect((await add(app, 0, 'GPU')).status).toBe(200);
  });
});
