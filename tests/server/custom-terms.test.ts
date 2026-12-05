import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse, isCustomTermsResponse } from '../../src/shared/payloadGuards.js';
import type { CustomTermsResponse } from '../../src/shared/types.js';
import { readJson, required } from '../helpers/narrow.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const json = { 'Content-Type': 'application/json' };

describe('Custom Terms API', () => {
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

  async function list(app: TestAppHarness): Promise<CustomTermsResponse> {
    const res = await fetch(`${app.baseUrl}/api/custom-terms`);
    expect(res.status).toBe(200);
    return readJson(res, isCustomTermsResponse);
  }

  function add(app: TestAppHarness, version: number, term: { source: string; target: string; note: string }) {
    return fetch(`${app.baseUrl}/api/custom-terms`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ version, term }),
    });
  }

  it('starts empty and keeps a manually added term in its own file across a restart', async () => {
    const app = await startApp();
    expect(await list(app)).toEqual({ version: 0, entries: [] });

    const res = await add(app, 0, { source: 'Transformer', target: '变换器', note: '机器学习' });
    expect(res.status).toBe(200);
    const added = await readJson(res, isCustomTermsResponse);
    expect(added.version).toBe(1);
    expect(added.entries).toHaveLength(1);
    expect(added.entries[0]?.id).toEqual(expect.any(String));
    expect(added.entries[0]).toMatchObject({
      source: 'Transformer',
      target: '变换器',
      note: '机器学习',
      origin: 'manual',
    });
    expect(added.entries[0]).not.toHaveProperty('originVideoTitle');

    const settingsOnDisk = await fs.readFile(path.join(app.dataDir, 'settings.json'), 'utf8');
    expect(settingsOnDisk).not.toContain('Transformer');

    await app.restart();
    expect(await list(app)).toEqual(added);
  });

  it('rejects a write made against an outdated version with CUSTOM_TERMS_VERSION_CONFLICT and changes nothing', async () => {
    const app = await startApp();
    await add(app, 0, { source: 'API', target: '', note: '' });

    const stale = await add(app, 0, { source: 'GPU', target: '图形处理器', note: '' });
    expect(stale.status).toBe(409);
    const body = await readJson(stale, isApiErrorResponse);
    expect(body.code).toBe('CUSTOM_TERMS_VERSION_CONFLICT');

    const after = await list(app);
    expect(after.version).toBe(1);
    expect(after.entries.map((entry) => entry.source)).toEqual(['API']);
  });

  it('rejects a duplicate by case-insensitive source and same target, but lets one source carry several targets', async () => {
    const app = await startApp();
    await add(app, 0, { source: 'Transformer', target: '变换器', note: '机器学习' });

    const duplicate = await add(app, 1, { source: 'transformer', target: '变换器', note: '别的备注' });
    expect(duplicate.status).toBe(409);
    expect((await readJson(duplicate, isApiErrorResponse)).code).toBe('DUPLICATE_CUSTOM_TERM');

    const sibling = await add(app, 1, { source: 'Transformer', target: '变压器', note: '电力' });
    expect(sibling.status).toBe(200);
    const after = await readJson(sibling, isCustomTermsResponse);
    expect(after.entries.map((entry) => [entry.source, entry.target, entry.note])).toEqual([
      ['Transformer', '变换器', '机器学习'],
      ['Transformer', '变压器', '电力'],
    ]);
  });

  it('rejects a term without a source', async () => {
    const app = await startApp();
    const res = await add(app, 0, { source: '   ', target: '空', note: '' });
    expect(res.status).toBe(400);
    expect((await readJson(res, isApiErrorResponse)).code).toBe('INVALID_CUSTOM_TERM');
    expect((await list(app)).version).toBe(0);
  });

  it('edits and deletes one entry at a time, and an edited Pre-analyzed Term becomes manual', async () => {
    const app = await startApp();
    await fs.writeFile(
      path.join(app.dataDir, 'custom-terms.json'),
      JSON.stringify({
        version: 4,
        entries: [
          {
            id: 'pre-1',
            source: 'Jensen Huang',
            target: '黄仁勋',
            note: '',
            origin: 'preAnalysis',
            originVideoTitle: 'GTC Keynote',
          },
          { id: 'pre-2', source: 'CUDA', target: '', note: '', origin: 'preAnalysis', originVideoTitle: 'GTC Keynote' },
        ],
      }),
    );
    await app.restart();
    expect((await list(app)).entries[0]).toMatchObject({ origin: 'preAnalysis', originVideoTitle: 'GTC Keynote' });

    const edited = await fetch(`${app.baseUrl}/api/custom-terms/pre-1`, {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ version: 4, term: { source: 'Jensen Huang', target: '黄仁勋', note: '英伟达 CEO' } }),
    });
    expect(edited.status).toBe(200);
    const afterEdit = await readJson(edited, isCustomTermsResponse);
    expect(afterEdit.version).toBe(5);
    expect(afterEdit.entries[0]).toEqual({
      id: 'pre-1',
      source: 'Jensen Huang',
      target: '黄仁勋',
      note: '英伟达 CEO',
      origin: 'manual',
    });

    const staleDelete = await fetch(`${app.baseUrl}/api/custom-terms/pre-2`, {
      method: 'DELETE',
      headers: json,
      body: JSON.stringify({ version: 4 }),
    });
    expect((await readJson(staleDelete, isApiErrorResponse)).code).toBe('CUSTOM_TERMS_VERSION_CONFLICT');

    const deleted = await fetch(`${app.baseUrl}/api/custom-terms/pre-2`, {
      method: 'DELETE',
      headers: json,
      body: JSON.stringify({ version: 5 }),
    });
    expect(deleted.status).toBe(200);
    const afterDelete = await readJson(deleted, isCustomTermsResponse);
    expect(afterDelete.version).toBe(6);
    expect(afterDelete.entries.map((entry) => entry.id)).toEqual(['pre-1']);

    await app.restart();
    expect(await list(app)).toEqual(afterDelete);
  });

  it('reports a missing entry with CUSTOM_TERM_NOT_FOUND', async () => {
    const app = await startApp();
    const res = await fetch(`${app.baseUrl}/api/custom-terms/${encodeURIComponent('nope')}`, {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({ version: 0, term: { source: 'x', target: '', note: '' } }),
    });
    expect(res.status).toBe(404);
    expect(required(await readJson(res, isApiErrorResponse)).code).toBe('CUSTOM_TERM_NOT_FOUND');
  });
});
