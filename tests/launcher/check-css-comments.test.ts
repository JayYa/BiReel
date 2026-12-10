import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanGitEnv } from '../helpers/cleanGitEnv.js';

const SCRIPT = resolve('scripts/check-css-comments.mjs');

let repo: string;

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, env: cleanGitEnv() });
}

async function write(relativePath: string, content: string): Promise<void> {
  const file = join(repo, relativePath);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, content);
}

function runCheck(): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: repo, env: cleanGitEnv(), encoding: 'utf8' });
  return { status: result.status, stderr: result.stderr };
}

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'bireel-css-comments-'));
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('CSS comment check', () => {
  it('passes CSS without comments, including comment-like text inside strings', async () => {
    await write('src/a.css', ".a::before {\n  content: '/* not a comment */';\n}\n");
    await write('src/b.css', '.b {\n  background: url("x/*y.svg");\n}\n');

    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('rejects comments in tracked and untracked CSS and names each location', async () => {
    await write('src/a.css', '.a {\n  color: red;\n}\n/* section\n   more */\n.b {\n  gap: 0; /* inline */\n}\n');
    git('add', 'src/a.css');
    await write('extension/popup.css', '/* top */\n');

    const { status, stderr } = runCheck();

    expect(status).toBe(1);
    expect(stderr).toContain('3 comments found');
    expect(stderr).toContain('src/a.css:4');
    expect(stderr).toContain('src/a.css:7');
    expect(stderr).toContain('extension/popup.css:1');
  });

  it('ignores CSS that git ignores', async () => {
    await write('.gitignore', 'dist/\n');
    await write('dist/app.css', '/* built */\n');

    expect(runCheck()).toEqual({ status: 0, stderr: '' });
  });

  it('falls back to filesystem scanning when git cannot access the repository', async () => {
    const brokenRepo = await mkdtemp(join(tmpdir(), 'bireel-css-fallback-'));
    try {
      await writeFile(join(brokenRepo, '.git'), 'gitdir: /nonexistent/worktree/gitdir\n');
      await mkdir(join(brokenRepo, 'src'), { recursive: true });
      await mkdir(join(brokenRepo, 'dist'), { recursive: true });
      await mkdir(join(brokenRepo, 'node_modules', 'pkg'), { recursive: true });
      await writeFile(join(brokenRepo, 'src', 'bad.css'), '/* comment */\n');
      await writeFile(join(brokenRepo, 'dist', 'built.css'), '/* ignored */\n');
      await writeFile(join(brokenRepo, 'node_modules', 'pkg', 'lib.css'), '/* ignored */\n');

      const result = spawnSync(process.execPath, [SCRIPT], {
        cwd: brokenRepo,
        env: cleanGitEnv(),
        encoding: 'utf8',
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('1 comment found');
      expect(result.stderr).toContain('src/bad.css:1');
      expect(result.stderr).not.toContain('dist/built.css');
      expect(result.stderr).not.toContain('node_modules');
    } finally {
      await rm(brokenRepo, { recursive: true, force: true });
    }
  });
});
