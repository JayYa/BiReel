import fs from 'node:fs/promises';
import { sleep, type Clock } from '../clock.js';
import { isWindowsLockError } from '../errno.js';

const MAX_REMOVE_ATTEMPTS = 5;

async function rmRetryingLocks(targetPath: string, clock: Clock, recursive: boolean): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rm(targetPath, { force: true, recursive });
      return;
    } catch (err) {
      if (!isWindowsLockError(err) || attempt >= MAX_REMOVE_ATTEMPTS) {
        throw err;
      }
      await sleep(clock, 30 * attempt);
    }
  }
}

export async function removeWithRetry(targetPath: string, clock: Clock): Promise<boolean> {
  try {
    await rmRetryingLocks(targetPath, clock, false);
    return true;
  } catch {
    return false;
  }
}

export async function removeTreeWithRetry(targetPath: string, clock: Clock): Promise<void> {
  await rmRetryingLocks(targetPath, clock, true);
}

export async function overwrite(filePath: string, content: string, clock: Clock): Promise<void> {
  await removeWithRetry(filePath, clock);
  await fs.writeFile(filePath, content, 'utf8');
}
