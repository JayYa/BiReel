import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(rootDir, 'scripts/lint/comment-baseline.json');
const RULE_CODE = 'bireel(no-comments)';

const USAGE = `Usage: node scripts/comments.mjs <command> [paths...]

  list   [paths...]  Print every banned comment as file:line: text
  strip  [paths...]  Delete every banned comment in the given files (all files when none given)
  ratchet [--allow-increase]
                     Rewrite the comment baseline from the current counts.
                     Refuses to raise a file's count unless --allow-increase is passed.`;

function inventory(paths) {
  const oxlint = join(rootDir, 'node_modules/oxlint/bin/oxlint');
  const result = spawnSync(process.execPath, [oxlint, '--format', 'json', ...(paths.length ? paths : ['.'])], {
    cwd: rootDir,
    env: { ...process.env, BIREEL_COMMENTS_INVENTORY: '1' },
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const report = JSON.parse(result.stdout);
  const comments = report.diagnostics
    .filter((diagnostic) => diagnostic.code === RULE_CODE)
    .map((diagnostic) => JSON.parse(diagnostic.message));
  const byFile = new Map();
  for (const comment of comments) {
    if (!byFile.has(comment.file)) byFile.set(comment.file, []);
    byFile.get(comment.file).push(comment);
  }
  for (const list of byFile.values()) list.sort((a, b) => a.range[0] - b.range[0]);
  return byFile;
}

function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

function list(paths) {
  let total = 0;
  for (const [file, comments] of inventory(paths)) {
    const source = readFileSync(join(rootDir, file), 'utf8');
    for (const comment of comments) {
      const text = comment.value.replace(/\s*\n\s*\*?\s*/g, ' ').trim();
      console.log(`${file}:${lineOf(source, comment.range[0])}: ${text}`);
      total += 1;
    }
  }
  console.log(`\n${total} comments`);
}

function stripComments(source, comments) {
  let output = source;
  let removedLines = 0;
  for (const { range } of [...comments].reverse()) {
    let [start, end] = range;
    const lineStart = output.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = output.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = output.length;
    const before = output.slice(lineStart, start);
    const after = output.slice(end, lineEnd);
    if (before.trim() === '' && after.trim() === '') {
      const removedText = output.slice(lineStart, Math.min(lineEnd + 1, output.length));
      removedLines += removedText.split('\n').length - (removedText.endsWith('\n') ? 1 : 0);
      output = output.slice(0, lineStart) + output.slice(Math.min(lineEnd + 1, output.length));
      const prevBlank = /(^|\n)[ \t]*\r?\n$/.test(output.slice(0, lineStart)) || lineStart === 0;
      const nextLineEnd = output.indexOf('\n', lineStart);
      const nextLine = output.slice(lineStart, nextLineEnd === -1 ? output.length : nextLineEnd);
      if (prevBlank && nextLine.trim() === '' && nextLineEnd !== -1) {
        output = output.slice(0, lineStart) + output.slice(nextLineEnd + 1);
        removedLines += 1;
      }
    } else {
      while (start > lineStart && /[ \t]/.test(output[start - 1])) start -= 1;
      if (after.trim() === '') end = lineEnd;
      output = output.slice(0, start) + output.slice(end).replace(/^[ \t]+(?=\r?\n|$)/, '');
    }
  }
  return { output, removedLines };
}

function strip(paths) {
  let files = 0;
  let comments = 0;
  let lines = 0;
  for (const [file, list] of inventory(paths)) {
    const fullPath = join(rootDir, file);
    const { output, removedLines } = stripComments(readFileSync(fullPath, 'utf8'), list);
    writeFileSync(fullPath, output);
    files += 1;
    comments += list.length;
    lines += removedLines;
  }
  console.log(`Removed ${comments} comments (${lines} whole lines) from ${files} files.`);
}

function ratchet(allowIncrease) {
  const previous = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const next = {};
  const increases = [];
  for (const [file, comments] of [...inventory([])].sort(([a], [b]) => a.localeCompare(b))) {
    next[file] = comments.length;
    if (comments.length > (previous[file] ?? 0)) increases.push(`${file}: ${previous[file] ?? 0} -> ${comments.length}`);
  }
  if (increases.length && !allowIncrease) {
    console.error(`Refusing to raise the comment baseline:\n  ${increases.join('\n  ')}`);
    process.exit(1);
  }
  writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
  const total = Object.values(next).reduce((sum, count) => sum + count, 0);
  console.log(`Comment baseline: ${total} comments across ${Object.keys(next).length} files.`);
}

const [command, ...args] = process.argv.slice(2);
if (command === 'list') list(args);
else if (command === 'strip') strip(args);
else if (command === 'ratchet') ratchet(args.includes('--allow-increase'));
else {
  console.log(USAGE);
  process.exit(command ? 1 : 0);
}
