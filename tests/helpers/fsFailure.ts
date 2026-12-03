import fs from 'node:fs/promises';
import { vi } from 'vitest';

type FailableFsMethod = 'readdir' | 'lstat' | 'stat' | 'mkdir' | 'rm' | 'readFile' | 'rename';

export function failFsCallFor(
  method: FailableFsMethod,
  targetPath: string,
  code: string,
  options: { times?: number } = {},
): void {
  let remaining = options.times ?? Number.POSITIVE_INFINITY;
  const failNow = (target: unknown): Error | null => {
    if (String(target) !== targetPath || remaining <= 0) {
      return null;
    }
    remaining -= 1;
    return Object.assign(new Error(`${code}: ${method} '${targetPath}'`), { code });
  };

  if (method === 'rm') {
    const real = fs.rm.bind(fs);
    vi.spyOn(fs, 'rm').mockImplementation(async (target, rmOptions) => {
      const error = failNow(target);
      if (error) throw error;
      return real(target, rmOptions);
    });
  } else if (method === 'lstat') {
    const real = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation(async (target) => {
      const error = failNow(target);
      if (error) throw error;
      return real(target);
    });
  } else if (method === 'stat') {
    const real = fs.stat.bind(fs);
    vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
      const error = failNow(args[0]);
      if (error) throw error;
      return Reflect.apply(real, fs, args);
    });
  } else if (method === 'mkdir') {
    const real = fs.mkdir.bind(fs);
    vi.spyOn(fs, 'mkdir').mockImplementation(async (...args) => {
      const error = failNow(args[0]);
      if (error) throw error;
      return Reflect.apply(real, fs, args);
    });
  } else if (method === 'rename') {
    const real = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      const error = failNow(to);
      if (error) throw error;
      return real(from, to);
    });
  } else if (method === 'readFile') {
    const real = fs.readFile.bind(fs);
    vi.spyOn(fs, 'readFile').mockImplementation(async (...args) => {
      const error = failNow(args[0]);
      if (error) throw error;
      return Reflect.apply(real, fs, args);
    });
  } else {
    const real = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(async (...args) => {
      const error = failNow(args[0]);
      if (error) throw error;
      return Reflect.apply(real, fs, args);
    });
  }
}

export interface HeldFsCall {
  reached: Promise<void>;
  release(): void;
}

export function holdFsCallFor(method: 'stat', targetPath: string): HeldFsCall {
  let markReached!: () => void;
  const reached = new Promise<void>((resolve) => {
    markReached = resolve;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;

  const real = fs[method].bind(fs);
  vi.spyOn(fs, method).mockImplementation(async (...args) => {
    if (!held && String(args[0]) === targetPath) {
      held = true;
      markReached();
      await released;
    }
    return Reflect.apply(real, fs, args);
  });
  return { reached, release };
}
