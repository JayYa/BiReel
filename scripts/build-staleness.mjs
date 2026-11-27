// Plain JavaScript on purpose: the launcher runs before dependencies (tsx,
// TypeScript) are installed, so it must work with a bare `node`.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Build outputs whose presence and age decide whether a rebuild is needed. */
export const BUILD_ARTIFACTS = ['dist/server/index.js', 'dist/client/index.html'];

/** Files and directories that feed the build; directories are walked recursively. */
export const BUILD_INPUTS = ['src', 'index.html', 'package.json', 'vite.config.ts'];

/** @param {string} path */
function newestMtime(path) {
  const stats = statSync(path);
  if (!stats.isDirectory()) return stats.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) {
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

/**
 * @param {{ rootDir: string, force?: boolean }} options
 * @returns {boolean}
 */
export function isBuildStale({ rootDir, force = false }) {
  if (force) return true;
  const artifacts = BUILD_ARTIFACTS.map((artifact) => join(rootDir, artifact));
  if (artifacts.some((artifact) => !existsSync(artifact))) return true;

  const oldestArtifact = Math.min(...artifacts.map((artifact) => statSync(artifact).mtimeMs));
  const newestInput = Math.max(
    0,
    ...BUILD_INPUTS.map((input) => join(rootDir, input))
      .filter((input) => existsSync(input))
      .map(newestMtime),
  );
  return newestInput > oldestArtifact;
}
