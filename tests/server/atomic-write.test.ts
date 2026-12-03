import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { atomicWriteJson, atomicWriteText } from '../../src/server/atomicWrite.js';

describe('Atomic file writes', () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (tempRoots.length > 0) {
      const root = tempRoots.pop();
      if (root) await fs.rm(root, { recursive: true, force: true });
    }
  });

  async function makeDir(): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-atomic-'));
    tempRoots.push(root);
    return root;
  }

  it('creates missing parent folders and replaces an existing file without leaving temp files', async () => {
    const root = await makeDir();
    const target = path.join(root, 'nested', 'settings.json');

    await atomicWriteText(target, 'first');
    await atomicWriteJson(target, { a: 1 });

    await expect(fs.readFile(target, 'utf8')).resolves.toBe('{\n  "a": 1\n}');
    await expect(fs.readdir(path.dirname(target))).resolves.toEqual(['settings.json']);
  });

  it('retries the final rename while Windows briefly locks the target', async () => {
    const root = await makeDir();
    const target = path.join(root, 'cookies.txt');
    const realRename = fs.rename.bind(fs);
    let failures = 0;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (failures < 2) {
        failures += 1;
        throw Object.assign(new Error('EBUSY: rename'), { code: 'EBUSY' });
      }
      return realRename(from, to);
    });

    await atomicWriteText(target, 'cookie data');

    await expect(fs.readFile(target, 'utf8')).resolves.toBe('cookie data');
    await expect(fs.readdir(root)).resolves.toEqual(['cookies.txt']);
  });

  it('gives up on a non-lock rename error and removes the temp file', async () => {
    const root = await makeDir();
    const target = path.join(root, 'jobs.json');
    vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('EIO: rename'), { code: 'EIO' }));

    await expect(atomicWriteText(target, 'x')).rejects.toMatchObject({ code: 'EIO' });

    await expect(fs.readdir(root)).resolves.toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('applies the requested private file mode', async () => {
    const root = await makeDir();
    const target = path.join(root, 'secret.txt');

    await atomicWriteText(target, 'secret', { mode: 0o600 });

    expect((await fs.stat(target)).mode & 0o777).toBe(0o600);
  });
});
