import fs from 'node:fs/promises';
import type { HostPlatform } from '../hostPlatform.js';

export interface PrivateFileModes {
  file: number;
  dir: number;
}

export function privateFileModes(host: HostPlatform): PrivateFileModes | null {
  if (host.platform === 'win32') {
    return null;
  }
  return { file: 0o600, dir: 0o700 };
}

export async function ensurePrivateDir(dir: string, modes: PrivateFileModes | null): Promise<void> {
  if (!modes) {
    await fs.mkdir(dir, { recursive: true });
    return;
  }
  await fs.mkdir(dir, { recursive: true, mode: modes.dir });
  await fs.chmod(dir, modes.dir);
}
