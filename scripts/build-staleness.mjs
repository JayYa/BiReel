import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const BUILD_ARTIFACTS = ['dist/server/index.js', 'dist/client/index.html'];

export const BUILD_INPUTS = ['src', 'index.html', 'package.json', 'vite.config.ts'];

function newestMtime(path) {
  const stats = statSync(path);
  if (!stats.isDirectory()) return stats.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) {
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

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
