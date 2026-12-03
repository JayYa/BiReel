import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { arrayOf, isRecord, isString, objectOf } from '../../src/shared/guards.js';
import { parseJson } from '../helpers/narrow.js';

const OXLINT = resolve('node_modules/oxlint/bin/oxlint');
const PLUGIN = resolve('scripts/lint/bireel-plugin.mjs');
const RULE = 'no-definite-assignment';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bireel-definite-assignment-'));
  const config = parseJson(await readFile(resolve('.oxlintrc.json'), 'utf8'), isRecord, '.oxlintrc.json');
  config.jsPlugins = [PLUGIN];
  delete config.$schema;
  await writeFile(join(dir, '.oxlintrc.json'), JSON.stringify(config));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeSource(relativePath: string, content: string): Promise<void> {
  const file = join(dir, relativePath);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

function definiteDiagnostics(): { filename: string; message: string }[] {
  const result = spawnSync(process.execPath, [OXLINT, '-c', '.oxlintrc.json', '-f', 'json', 'src', 'tests'], {
    cwd: dir,
    encoding: 'utf8',
  });
  const report = parseJson(
    result.stdout,
    objectOf({ diagnostics: arrayOf(objectOf({ filename: isString, code: isString, message: isString })) }),
    'oxlint report',
  );
  return report.diagnostics
    .filter((d) => d.code.includes(RULE))
    .map((d) => ({ filename: d.filename.replaceAll('\\', '/'), message: d.message }));
}

describe('bireel/no-definite-assignment', () => {
  it('rejects definite assignment assertions on variables and class fields in src and tests', async () => {
    await writeSource('src/server/a.ts', ['export class A {', '  name!: string;', '}', ''].join('\n'));
    await writeSource(
      'tests/b.test.ts',
      [
        'let done!: () => void;',
        'export const p = new Promise<void>((resolve) => {',
        '  done = resolve;',
        '});',
        'done();',
        '',
      ].join('\n'),
    );

    const diagnostics = definiteDiagnostics();
    expect(diagnostics.map((d) => d.filename).sort()).toEqual(['src/server/a.ts', 'tests/b.test.ts']);
    expect(diagnostics[0]?.message).toContain('Promise.withResolvers');
  });

  it('allows ordinary declarations', async () => {
    await writeSource(
      'src/server/c.ts',
      ['export const { promise, resolve } = Promise.withResolvers<void>();', 'export let count = 0;', ''].join('\n'),
    );

    expect(definiteDiagnostics()).toEqual([]);
  });
});
