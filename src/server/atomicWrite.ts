import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sleep, systemClock } from './clock.js';
import { isWindowsLockError } from './errno.js';

export interface AtomicWriteOptions {
  mode?: number;
}

export async function atomicWriteText(
  filePath: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${systemClock.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  try {
    if (options.mode === undefined) {
      await fs.writeFile(tempFile, content, 'utf8');
    } else {
      await fs.writeFile(tempFile, content, { encoding: 'utf8', mode: options.mode });
      await fs.chmod(tempFile, options.mode);
    }
    await renameRetryingLocks(tempFile, filePath, { signal: undefined, retryDelayMs: 20 });
  } catch (err) {
    await fs.rm(tempFile, { force: true }).catch(() => {});
    throw err;
  }
}

export async function renameRetryingLocks(
  source: string,
  target: string,
  { signal, retryDelayMs }: { signal: AbortSignal | undefined; retryDelayMs: number },
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      await fs.rename(source, target);
      return;
    } catch (err) {
      signal?.throwIfAborted();
      if (attempt >= 5 || !isWindowsLockError(err)) throw err;
      await sleep(systemClock, retryDelayMs * attempt, signal);
    }
  }
}

export async function atomicWriteJson(
  filePath: string,
  payload: unknown,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await atomicWriteText(filePath, JSON.stringify(payload, null, 2), options);
}
