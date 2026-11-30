import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BASELINE_FILE, countAssertions } from './check-lint-baseline.mjs';

export const DEFAULT_SINCE = 'origin/main';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function splitNul(output) {
  return output.split('\0').filter((part) => part !== '');
}

function mergeBase(cwd, since) {
  try {
    return git(cwd, ['merge-base', since, 'HEAD']).trim();
  } catch {
    return null;
  }
}

function touchedPaths(cwd, base) {
  const changed = splitNul(git(cwd, ['diff', '--name-only', '-z', '--no-renames', base]));
  const untracked = splitNul(git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']));
  return [...new Set([...changed, ...untracked])].sort((a, b) => a.localeCompare(b));
}

function baselineAt(cwd, base) {
  try {
    return JSON.parse(git(cwd, ['show', `${base}:${BASELINE_FILE}`]));
  } catch {
    return {};
  }
}

function total(counts, path) {
  return Object.values(counts[path] ?? {}).reduce((sum, count) => sum + count, 0);
}

export function checkTouchedAssertions({ cwd, since }) {
  const base = mergeBase(cwd, since);
  if (base === null) {
    return {
      ok: false,
      message: `touched assertions: cannot find a merge-base with ${since}. Fetch it (\`git fetch origin\`) or pass \`--since <ref>\`.`,
    };
  }
  const before = baselineAt(cwd, base);
  const after = countAssertions(cwd);
  const rows = touchedPaths(cwd, base).map((path) => ({ path, before: total(before, path), after: total(after, path) }));
  const beforeSum = rows.reduce((sum, row) => sum + row.before, 0);
  if (beforeSum === 0) return { ok: true, message: '' };

  const stuck = rows.filter((row) => row.before > 0 && row.after >= row.before);
  const afterSum = rows.reduce((sum, row) => sum + row.after, 0);
  if (stuck.length === 0 && afterSum < beforeSum) return { ok: true, message: '' };

  const listed = stuck.length > 0 ? stuck : rows.filter((row) => row.before > 0 || row.after > 0);
  return {
    ok: false,
    message: [
      `touched assertions: every file this branch touches must leave with fewer assertions than ${since} recorded in ${BASELINE_FILE}.`,
      ...listed.map((row) => `  ${row.path}: ${row.after} (${since} had ${row.before})`),
      `  touched files in total: ${afterSum} (${since} had ${beforeSum})`,
      '',
      'Narrow at least one assertion in each listed file (type guard, `in`, `instanceof`, or validation at the edge),',
      'then run `node scripts/check-lint-baseline.mjs --update`. Moving assertions into new files does not count as a drop.',
    ].join('\n'),
  };
}

function sinceArg(argv) {
  const index = argv.lastIndexOf('--since');
  return index === -1 ? DEFAULT_SINCE : argv[index + 1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = checkTouchedAssertions({ cwd: process.cwd(), since: sinceArg(process.argv) });
  if (!result.ok) {
    process.stderr.write(`${result.message}\n`);
    process.exit(1);
  }
}
