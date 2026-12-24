import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MAX_TOKENS = 5_000;
export const BYTES_PER_TOKEN = 4;

const IGNORED_SKILL_PATTERNS = [/^\.agents\/skills\//, /^\.claude\/skills\//, /^skills\//];

export function isIgnoredSkillPath(filePath) {
  return IGNORED_SKILL_PATTERNS.some((pattern) => pattern.test(filePath));
}

function git(cwd, args, input) {
  return execFileSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function splitNul(output) {
  return output.split('\0').filter((part) => part !== '');
}

function stagedTextFiles(cwd) {
  const fields = splitNul(git(cwd, ['diff', '--cached', '--numstat', '-z', '--no-renames', '--diff-filter=ACMR']));
  return fields
    .map((field) => field.split('\t'))
    .filter(([added]) => added !== '-')
    .map(([, , path]) => path);
}

function generatedFiles(cwd, paths) {
  if (paths.length === 0) return new Set();
  const fields = splitNul(
    git(cwd, ['check-attr', '-z', '--cached', '--stdin', 'linguist-generated'], paths.join('\0')),
  );
  const generated = new Set();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const value = fields[i + 2];
    if (value !== 'unspecified' && value !== 'unset' && value !== 'false') generated.add(fields[i]);
  }
  return generated;
}

function stagedSizes(cwd, paths) {
  if (paths.length === 0) return [];
  const output = git(
    cwd,
    ['cat-file', '--batch-check=%(objectsize)'],
    paths.map((path) => `:${path}`).join('\n') + '\n',
  );
  return output.trim().split('\n').map(Number);
}

export function findOversizedStagedFiles({ cwd }) {
  const candidates = stagedTextFiles(cwd).filter((path) => !isIgnoredSkillPath(path));
  const generated = generatedFiles(cwd, candidates);
  const authored = candidates.filter((path) => !generated.has(path));
  const sizes = stagedSizes(cwd, authored);
  return authored
    .map((path, index) => ({ path, bytes: sizes[index], tokens: Math.ceil(sizes[index] / BYTES_PER_TOKEN) }))
    .filter(({ tokens }) => tokens > MAX_TOKENS);
}

function formatNumber(value) {
  return value.toLocaleString('en-US');
}

export function formatOversizedReport(oversized) {
  const width = Math.max(...oversized.map(({ path }) => path.length));
  const rows = oversized.map(
    ({ path, bytes, tokens }) =>
      `  ${path.padEnd(width)}  ${formatNumber(tokens)} tokens (${formatNumber(bytes)} bytes)`,
  );
  const noun = oversized.length === 1 ? 'file exceeds' : 'files exceed';
  return [
    `pre-commit: ${oversized.length} staged ${noun} the ${formatNumber(MAX_TOKENS)}-token limit`,
    `(tokens = bytes / ${BYTES_PER_TOKEN}, so at most ${formatNumber(MAX_TOKENS * BYTES_PER_TOKEN)} bytes per file):`,
    '',
    ...rows,
    '',
    'Split each file listed above before committing:',
    "  1. Find the seams. Group the file's exports and helpers by the concept they serve",
    '     (parsing, state transitions, I/O, rendering, one React component, ...). Each group becomes a module.',
    '  2. Move each group into its own file named for that concept, e.g. src/server/jobs/jobOrchestrator.ts ->',
    '     src/server/jobs/queue.ts and src/server/jobs/translation.ts.',
    `     Aim well below the limit (under ~${formatNumber(Math.round(MAX_TOKENS * 0.7))} tokens) so the next edit still fits.`,
    '  3. Keep importers working: either leave the original path as a thin entry point that re-exports',
    '     the moved pieces, or update every import of the old path (search the repo for it).',
    '  4. Split test files along the same seams: one test file per module or per behavior, e.g.',
    '     tests/server/jobs-lifecycle.test.ts -> jobs-lifecycle-start.test.ts and jobs-lifecycle-cancel.test.ts.',
    '     Move shared fixtures and setup into tests/helpers/ instead of copying them.',
    '  5. Split stylesheets by component or page, and import each part where it is used.',
    '  6. Run `pnpm run check`, stage the new and changed files with `git add`, and commit again.',
    '',
    'If a listed file is generated or a lockfile rather than authored, exclude it in .gitattributes:',
    '  path/to/file linguist-generated',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const oversized = findOversizedStagedFiles({ cwd: process.cwd() });
  if (oversized.length > 0) {
    process.stderr.write(`${formatOversizedReport(oversized)}\n`);
    process.exit(1);
  }
}
