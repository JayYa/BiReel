import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const FALLBACK_SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.claude', '.agents', '.codex', 'coverage']);

export function findCssComments(source) {
  const lines = [];
  let line = 1;
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (char === '\n') line += 1;
    if (quote !== null) {
      if (char === '\\') {
        if (source[i + 1] === '\n') line += 1;
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '/' && source[i + 1] === '*') {
      lines.push(line);
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      for (let j = i + 2; j < stop; j += 1) if (source[j] === '\n') line += 1;
      i = stop - 1;
    }
  }
  return lines;
}

function walkCssFiles(root, dir, results) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!FALLBACK_SKIP_DIRS.has(entry.name)) {
        walkCssFiles(root, join(dir, entry.name), results);
      }
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      results.push(relative(root, join(dir, entry.name)).replaceAll('\\', '/'));
    }
  }
  return results;
}

function trackedCssFiles(cwd) {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.css'],
      {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    return output.split('\0').filter((path) => path !== '' && existsSync(join(cwd, path)));
  } catch {
    return walkCssFiles(cwd, cwd, []);
  }
}

export function findCommentedCss({ cwd }) {
  return trackedCssFiles(cwd).flatMap((path) =>
    findCssComments(readFileSync(join(cwd, path), 'utf8')).map((line) => `${path}:${line}`),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = findCommentedCss({ cwd: process.cwd() });
  if (found.length > 0) {
    process.stderr.write(
      [
        `css: ${found.length} comment${found.length === 1 ? '' : 's'} found. Comments are banned in CSS too:`,
        ...found.map((location) => `  ${location}`),
        'Delete each one, or record the decision in docs/adr/.',
        '',
      ].join('\n'),
    );
    process.exit(1);
  }
}
