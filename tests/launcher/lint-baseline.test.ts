import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve('scripts/check-lint-baseline.mjs');
const ONE_ASSERTION = 'export const value = JSON.parse("1") as number;\n';
const TWO_ASSERTIONS = `${ONE_ASSERTION}export const other = JSON.parse("2") as number;\n`;
const NO_ASSERTIONS = 'export const value: unknown = JSON.parse("1");\n';

let dir: string;

async function writeSource(content: string): Promise<void> {
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', 'a.ts'), content);
}

function runCheck(...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr };
}

async function readBaseline(): Promise<unknown> {
  return JSON.parse(await readFile(join(dir, 'lint-baseline.json'), 'utf8'));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bireel-baseline-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('lint baseline check', () => {
  it('records existing assertions per file and rule on first update, then passes', async () => {
    await writeSource(ONE_ASSERTION);

    expect(runCheck('--update').status).toBe(0);
    expect(await readBaseline()).toEqual({ 'src/a.ts': { 'consistent-type-assertions': 1 } });
    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('rejects a file that gains an assertion and refuses to record it', async () => {
    await writeSource(ONE_ASSERTION);
    runCheck('--update');
    await writeSource(TWO_ASSERTIONS);

    const check = runCheck();
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/a.ts  consistent-type-assertions: 2 (baseline 1)');
    expect(check.stderr).toContain('Narrow the value instead');

    expect(runCheck('--update').status).toBe(1);
    expect(await readBaseline()).toEqual({ 'src/a.ts': { 'consistent-type-assertions': 1 } });
  });

  it('asks to lock in a removed assertion until the baseline is updated', async () => {
    await writeSource(ONE_ASSERTION);
    runCheck('--update');
    await writeSource(NO_ASSERTIONS);

    const check = runCheck();
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/a.ts  consistent-type-assertions: 0 (baseline 1)');
    expect(check.stderr).toContain('--update');

    expect(runCheck('--update').status).toBe(0);
    expect(await readBaseline()).toEqual({});
    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('accepts an assertion moved to another file once the baseline is updated', async () => {
    await writeSource(ONE_ASSERTION);
    runCheck('--update');
    await writeSource(NO_ASSERTIONS);
    await writeFile(join(dir, 'src', 'b.ts'), ONE_ASSERTION);

    const check = runCheck();
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/b.ts  consistent-type-assertions: 1 (baseline 0)');
    expect(check.stderr).toContain('moved existing assertions');

    expect(runCheck('--update').status).toBe(0);
    expect(await readBaseline()).toEqual({ 'src/b.ts': { 'consistent-type-assertions': 1 } });
    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('allows `as const` and `satisfies`', async () => {
    await writeSource('export const tiers = ["1080p"] as const;\nexport const n = 1 satisfies number;\n');

    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });
});
