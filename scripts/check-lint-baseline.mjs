import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OXLINT = join(REPO_ROOT, 'node_modules', 'oxlint', 'bin', 'oxlint');
const CONFIG = join(REPO_ROOT, 'scripts', 'lint', 'assertions.oxlintrc.json');
export const BASELINE_FILE = 'lint-baseline.json';
const TARGETS = ['src', 'tests', 'scripts'];

function runOxlint(cwd) {
  const targets = TARGETS.filter((target) => existsSync(join(cwd, target)));
  if (targets.length === 0) return [];
  let output;
  try {
    output = execFileSync(process.execPath, [OXLINT, '-c', CONFIG, '-f', 'json', ...targets], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (typeof err.stdout !== 'string' || err.stdout === '') throw err;
    output = err.stdout;
  }
  return JSON.parse(output).diagnostics;
}

export function countAssertions(cwd) {
  const counts = {};
  for (const { filename, code } of runOxlint(cwd)) {
    const path = filename.replaceAll('\\', '/');
    const rule = code.replace(/^typescript\((.*)\)$/, '$1');
    counts[path] ??= {};
    counts[path][rule] = (counts[path][rule] ?? 0) + 1;
  }
  return sortCounts(counts);
}

function sortCounts(counts) {
  const sorted = {};
  for (const path of Object.keys(counts).sort()) {
    sorted[path] = {};
    for (const rule of Object.keys(counts[path]).sort()) sorted[path][rule] = counts[path][rule];
  }
  return sorted;
}

function readBaseline(cwd) {
  const file = join(cwd, BASELINE_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

export function compareToBaseline(baseline, current) {
  const grown = [];
  const shrunk = [];
  const paths = new Set([...Object.keys(baseline), ...Object.keys(current)]);
  for (const path of [...paths].sort()) {
    const rules = new Set([...Object.keys(baseline[path] ?? {}), ...Object.keys(current[path] ?? {})]);
    for (const rule of [...rules].sort()) {
      const allowed = baseline[path]?.[rule] ?? 0;
      const actual = current[path]?.[rule] ?? 0;
      if (actual > allowed) grown.push({ path, rule, allowed, actual });
      if (actual < allowed) shrunk.push({ path, rule, allowed, actual });
    }
  }
  return { grown, shrunk };
}

function formatRows(rows) {
  return rows.map(({ path, rule, allowed, actual }) => `  ${path}  ${rule}: ${actual} (baseline ${allowed})`);
}

function totalsByRule(counts) {
  const totals = {};
  for (const rules of Object.values(counts)) {
    for (const [rule, count] of Object.entries(rules)) totals[rule] = (totals[rule] ?? 0) + count;
  }
  return totals;
}

export function grownTotals(baseline, current) {
  const before = totalsByRule(baseline);
  return Object.entries(totalsByRule(current))
    .filter(([rule, actual]) => actual > (before[rule] ?? 0))
    .map(([rule, actual]) => ({ path: '(all files)', rule, allowed: before[rule] ?? 0, actual }));
}

function writeBaseline(cwd, counts) {
  writeFileSync(join(cwd, BASELINE_FILE), `${JSON.stringify(counts, null, 2)}\n`);
  return { ok: true, message: '' };
}

const NARROW_HINT = 'Narrow the value instead (type guard, `in`, `instanceof`, or validation at the edge).';

function updateBaseline(cwd, current) {
  if (!existsSync(join(cwd, BASELINE_FILE))) return writeBaseline(cwd, current);
  const grown = grownTotals(readBaseline(cwd), current);
  if (grown.length === 0) return writeBaseline(cwd, current);
  return {
    ok: false,
    message: [
      'lint baseline: refusing to update, the repo-wide count grew:',
      ...formatRows(grown),
      '',
      NARROW_HINT,
      'The baseline only shrinks, so new assertions cannot be added to it.',
    ].join('\n'),
  };
}

export function checkLintBaseline({ cwd, update }) {
  const current = countAssertions(cwd);
  if (update) return updateBaseline(cwd, current);
  const { grown, shrunk } = compareToBaseline(readBaseline(cwd), current);
  if (grown.length > 0) {
    return {
      ok: false,
      message: [
        `lint baseline: ${grown.length} file/rule pair(s) gained a type assertion or non-null assertion:`,
        ...formatRows(grown),
        '',
        NARROW_HINT,
        'If the diff only moved existing assertions between files (a split or rename),',
        'run `node scripts/check-lint-baseline.mjs --update`; it accepts the move while the repo-wide count does not grow.',
      ].join('\n'),
    };
  }
  if (shrunk.length > 0) {
    return {
      ok: false,
      message: [
        `lint baseline: ${shrunk.length} file/rule pair(s) dropped below the baseline:`,
        ...formatRows(shrunk),
        '',
        'Lock in the progress: run `node scripts/check-lint-baseline.mjs --update` and commit lint-baseline.json.',
      ].join('\n'),
    };
  }
  return { ok: true, message: '' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = checkLintBaseline({ cwd: process.cwd(), update: process.argv.includes('--update') });
  if (!result.ok) {
    process.stderr.write(`${result.message}\n`);
    process.exit(1);
  }
}
