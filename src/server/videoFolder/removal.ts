import fs from 'node:fs/promises';
import { sleep, systemClock } from '../clock.js';
import { isWindowsLockError } from '../errno.js';

const MAX_REMOVE_ATTEMPTS = 5;

async function rmRetryingLocks(targetPath: string, recursive: boolean): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rm(targetPath, { force: true, recursive });
      return;
    } catch (err) {
      if (!isWindowsLockError(err) || attempt >= MAX_REMOVE_ATTEMPTS) {
        throw err;
      }
      await sleep(systemClock, 30 * attempt);
    }
  }
}

export async function removeWithRetry(targetPath: string): Promise<boolean> {
  try {
    await rmRetryingLocks(targetPath, false);
    return true;
  } catch {
    return false;
  }
}

export async function removeTreeWithRetry(targetPath: string): Promise<void> {
  await rmRetryingLocks(targetPath, true);
}

export async function overwrite(filePath: string, content: string): Promise<void> {
  await removeWithRetry(filePath);
  await fs.writeFile(filePath, content, 'utf8');
}
