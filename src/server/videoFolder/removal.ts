import fs from 'node:fs/promises';
import { sleep, type Clock } from '../clock.js';
import { isWindowsLockError } from '../errno.js';

const MAX_REMOVE_ATTEMPTS = 5;

export async function removeWithRetry(targetPath: string, clock: Clock): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rm(targetPath, { force: true });
      return true;
    } catch (err) {
      if (!isWindowsLockError(err) || attempt >= MAX_REMOVE_ATTEMPTS) {
        return false;
      }
      await sleep(clock, 30 * attempt);
    }
  }
}

export async function overwrite(filePath: string, content: string, clock: Clock): Promise<void> {
  await removeWithRetry(filePath, clock);
  await fs.writeFile(filePath, content, 'utf8');
}
