import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanGitEnv } from '../helpers/cleanGitEnv.js';

const SCRIPT = resolve('scripts/check-file-size.mjs');
const LIMIT_BYTES = 20_000;

let repo: string;

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, env: cleanGitEnv() });
}

async function write(relativePath: string, content: string | Buffer): Promise<void> {
  const file = join(repo, relativePath);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, content);
}

async function stage(relativePath: string, content: string | Buffer): Promise<void> {
  await write(relativePath, content);
  git('add', relativePath);
}

function runHook(): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: repo, env: cleanGitEnv(), encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr };
}

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'bireel-size-'));
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'core.autocrlf', 'false');
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('pre-commit file size check', () => {
  it('passes a staged file at exactly 5,000 tokens', async () => {
    await stage('src/ok.ts', 'a'.repeat(LIMIT_BYTES));

    expect(runHook()).toEqual({ status: 0, stderr: '' });
  });

  it('rejects a staged file over 5,000 tokens and explains how to split it', async () => {
    await stage('src/big.ts', 'a'.repeat(LIMIT_BYTES + 1));

    const { status, stderr } = runHook();

    expect(status).toBe(1);
    expect(stderr).toContain('src/big.ts  5,001 tokens (20,001 bytes)');
    expect(stderr).toContain('Split each file listed above before committing');
    expect(stderr).toContain('re-exports');
    expect(stderr).toContain('linguist-generated');
  });

  it('measures the staged content, not the working tree', async () => {
    await stage('src/shrunk.ts', 'a'.repeat(LIMIT_BYTES + 1));
    await write('src/shrunk.ts', 'small');

    expect(runHook().status).toBe(1);

    await stage('src/shrunk.ts', 'small');
    await write('src/shrunk.ts', 'a'.repeat(LIMIT_BYTES + 1));

    expect(runHook().status).toBe(0);
  });

  it('ignores oversized files that are not staged', async () => {
    await stage('src/ok.ts', 'small');
    await write('src/untracked.ts', 'a'.repeat(LIMIT_BYTES + 1));

    expect(runHook().status).toBe(0);
  });

  it('ignores files marked linguist-generated in the staged .gitattributes', async () => {
    await stage('.gitattributes', 'pnpm-lock.yaml linguist-generated\nsrc/gen/** linguist-generated\n');
    await stage('pnpm-lock.yaml', 'a'.repeat(LIMIT_BYTES * 2));
    await stage('src/gen/client.ts', 'a'.repeat(LIMIT_BYTES * 2));

    expect(runHook().status).toBe(0);
  });

  it('ignores binary files', async () => {
    await stage('assets/logo.png', Buffer.alloc(LIMIT_BYTES * 2));

    expect(runHook().status).toBe(0);
  });

  it('lists every oversized file in paths with spaces', async () => {
    await stage('src/one big.ts', 'a'.repeat(LIMIT_BYTES + 4));
    await stage('src/two.css', 'a'.repeat(LIMIT_BYTES * 2));

    const { status, stderr } = runHook();

    expect(status).toBe(1);
    expect(stderr).toContain('2 staged files exceed');
    expect(stderr).toContain('src/one big.ts  5,001 tokens');
    expect(stderr).toContain('src/two.css     10,000 tokens');
  });
});
