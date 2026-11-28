import fs from 'node:fs/promises';
import { vi } from 'vitest';

type FailableFsMethod = 'readdir' | 'lstat';

export function failFsCallFor(method: FailableFsMethod, targetPath: string, code: string): void {
  const real = fs[method].bind(fs) as (...args: unknown[]) => Promise<unknown>;
  vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
    if (String(args[0]) === targetPath) {
      return Promise.reject(Object.assign(new Error(`${code}: ${method} '${targetPath}'`), { code }));
    }
    return real(...args);
  }) as never);
}
