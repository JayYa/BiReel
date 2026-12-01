import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sleep, type Clock } from './clock.js';
import { isErrnoCode } from './errno.js';

const WINDOWS_LOCK_ERROR_CODES = ['EPERM', 'EBUSY', 'EACCES'];

export interface AtomicWriteOptions {
  clock: Clock;
  mode?: number;
}

export async function atomicWriteText(
  filePath: string,
  content: string,
  options: AtomicWriteOptions,
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${options.clock.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  try {
    if (options.mode === undefined) {
      await fs.writeFile(tempFile, content, 'utf8');
    } else {
      await fs.writeFile(tempFile, content, { encoding: 'utf8', mode: options.mode });
      await fs.chmod(tempFile, options.mode);
    }
  } catch (err) {
    await fs.rm(tempFile, { force: true }).catch(() => {});
    throw err;
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(tempFile, filePath);
      return;
    } catch (err) {
      if (isErrnoCode(err, ...WINDOWS_LOCK_ERROR_CODES)) {
        lastError = err;
        await sleep(options.clock, 20 * (attempt + 1));
        continue;
      }
      await fs.rm(tempFile, { force: true }).catch(() => {});
      throw err;
    }
  }

  await fs.rm(tempFile, { force: true }).catch(() => {});
  throw lastError;
}

export async function atomicWriteJson(
  filePath: string,
  payload: unknown,
  options: AtomicWriteOptions,
): Promise<void> {
  await atomicWriteText(filePath, JSON.stringify(payload, null, 2), options);
}
