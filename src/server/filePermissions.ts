import fs from 'node:fs/promises';
import type { HostPlatform } from './hostPlatform.js';

/** POSIX modes that keep credentials readable by the current user only. */
export interface PrivateFileModes {
  /** Mode for sensitive files (settings with the DeepSeek API key, uploaded cookies.txt). */
  file: number;
  /** Mode for the data directory that holds them. */
  dir: number;
}

/**
 * Modes used to protect credentials on the given host, or `null` when the host has no
 * POSIX permission model worth applying (Windows keeps its default ACL behaviour).
 */
export function privateFileModes(host: HostPlatform): PrivateFileModes | null {
  if (host.platform === 'win32') {
    return null;
  }
  return { file: 0o600, dir: 0o700 };
}

/**
 * Creates `dir` if needed and, when `modes` is given, restricts it to `modes.dir`.
 * An existing directory with looser permissions is tightened too.
 */
export async function ensurePrivateDir(dir: string, modes: PrivateFileModes | null): Promise<void> {
  if (!modes) {
    await fs.mkdir(dir, { recursive: true });
    return;
  }
  await fs.mkdir(dir, { recursive: true, mode: modes.dir });
  await fs.chmod(dir, modes.dir);
}
