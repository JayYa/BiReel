import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve('scripts/check-touched-assertions.mjs');
const BASELINE_SCRIPT = resolve('scripts/check-lint-baseline.mjs');
const ONE_ASSERTION = 'export const value = JSON.parse("1") as number;\n';
const TWO_ASSERTIONS = `${ONE_ASSERTION}export const other = JSON.parse("2") as number;\n`;
const NO_ASSERTIONS = 'export const value: unknown = JSON.parse("1");\n';

let dir: string;

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
}

async function writeSource(name: string, content: string): Promise<void> {
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, 'src', name), content);
}

function updateBaseline(): void {
  spawnSync(process.execPath, [BASELINE_SCRIPT, '--update'], { cwd: dir });
}

function runCheck(...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT, '--since', 'main', ...args], { cwd: dir, encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bireel-touched-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'core.autocrlf', 'false');
  await writeSource('a.ts', TWO_ASSERTIONS);
  await writeSource('clean.ts', NO_ASSERTIONS);
  updateBaseline();
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('switch', '-q', '-c', 'feature');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('touched assertions check', () => {
  it('passes when the branch touches only files without baseline assertions', async () => {
    await writeSource('clean.ts', `${NO_ASSERTIONS}export const more = 1;\n`);

    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('rejects a touched file that leaves with as many assertions as main had', async () => {
    await writeSource('a.ts', `${TWO_ASSERTIONS}export const more = 1;\n`);

    const check = runCheck();
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('src/a.ts: 2 (main had 2)');
  });

  it('accepts a touched file that drops an assertion, committed or not', async () => {
    await writeSource('a.ts', ONE_ASSERTION);
    updateBaseline();

    expect(runCheck()).toEqual({ status: 0, stderr: '' });

    git('add', '-A');
    git('commit', '-q', '-m', 'narrow');
    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('rejects assertions moved into a new file by a split', async () => {
    await writeSource('a.ts', ONE_ASSERTION);
    await writeSource('a-split.ts', ONE_ASSERTION);
    updateBaseline();

    const check = runCheck();
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('touched files in total: 2 (main had 2)');
  });

  it('fails loudly when the comparison ref is missing', () => {
    const check = runCheck('--since', 'no-such-ref');
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('cannot find a merge-base with no-such-ref');
  });
});
