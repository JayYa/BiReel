import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isBuildStale } from '../../scripts/build-staleness.mjs';

const OLD = new Date('2026-01-01T00:00:00Z');
const NEW = new Date('2026-06-01T00:00:00Z');

let root: string;

async function writeAt(relativePath: string, time: Date): Promise<void> {
  const file = join(root, relativePath);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, 'x');
  await utimes(file, time, time);
}

async function writeProject({ sourceTime, distTime }: { sourceTime: Date; distTime: Date }) {
  await writeAt('src/server/deep/nested.ts', sourceTime);
  await writeAt('index.html', sourceTime);
  await writeAt('package.json', sourceTime);
  await writeAt('vite.config.ts', sourceTime);
  await writeAt('dist/server/index.js', distTime);
  await writeAt('dist/client/index.html', distTime);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bireel-launcher-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('isBuildStale', () => {
  it('reports stale when a build artifact is missing', async () => {
    await writeProject({ sourceTime: OLD, distTime: NEW });
    await rm(join(root, 'dist/client/index.html'));

    expect(isBuildStale({ rootDir: root })).toBe(true);
  });

  it('reports stale when a source file is newer than the build', async () => {
    await writeProject({ sourceTime: OLD, distTime: NEW });
    await writeAt('src/server/deep/nested.ts', new Date('2026-07-01T00:00:00Z'));

    expect(isBuildStale({ rootDir: root })).toBe(true);
  });

  it('reports fresh when every artifact is newer than every input', async () => {
    await writeProject({ sourceTime: OLD, distTime: NEW });

    expect(isBuildStale({ rootDir: root })).toBe(false);
  });

  it('reports stale when a rebuild is forced, even if the build is fresh', async () => {
    await writeProject({ sourceTime: OLD, distTime: NEW });

    expect(isBuildStale({ rootDir: root, force: true })).toBe(true);
  });
});
