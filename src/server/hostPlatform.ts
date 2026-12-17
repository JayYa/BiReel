import { execFile, spawn, type ChildProcess, type ExecFileOptions, type SpawnOptions } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { systemClock, type Clock } from './clock.js';

const execFileAsync = promisify(execFile);

import type { HostPlatformName } from '../shared/types.js';

export type { HostPlatformName };

export type HostEnv = Readonly<Record<string, string | undefined>>;

export interface CommandRunner {
  execFile(
    command: string,
    args: readonly string[],
    options: ExecFileOptions,
  ): Promise<{ stdout: string; stderr: string }>;
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
}

export interface HostPlatform {
  platform: HostPlatformName;
  env: HostEnv;
  homedir: string;
  cwd: string;
  locale: string;
  nodeExecutable: string;
  commands: CommandRunner;
  clock: Clock;
}

export function toHostPlatformName(platform: NodeJS.Platform): HostPlatformName {
  if (platform === 'win32' || platform === 'darwin') {
    return platform;
  }
  return 'linux';
}

export function terminateTree(host: Pick<HostPlatform, 'platform' | 'commands'>, child: ChildProcess): void {
  if (child.exitCode !== null || child.killed) {
    return;
  }
  if (host.platform === 'win32' && typeof child.pid === 'number') {
    const killer = host.commands.spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.on('error', () => {
      child.kill();
    });
    killer.on('close', (code) => {
      if (code !== 0 && child.exitCode === null) {
        child.kill();
      }
    });
    return;
  }
  child.kill('SIGTERM');
}

export const systemCommandRunner: CommandRunner = {
  async execFile(command, args, options) {
    const { signal } = options;
    const checkAbort = () => {
      if (signal?.aborted)
        throw Object.assign(new Error('The operation was aborted', { cause: signal.reason }), {
          name: 'AbortError',
          code: 'ABORT_ERR',
        });
    };
    checkAbort();
    const killTree = process.platform === 'win32' && signal;
    const pending = execFileAsync(command, [...args], {
      ...options,
      signal: killTree ? undefined : signal,
      encoding: 'utf8',
    });
    const onAbort = () => terminateTree({ platform: 'win32', commands: systemCommandRunner }, pending.child);
    if (killTree) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await pending;
      checkAbort();
      return result;
    } catch (err) {
      checkAbort();
      throw err;
    } finally {
      if (killTree) signal.removeEventListener('abort', onAbort);
    }
  },
  spawn(command, args, options) {
    return spawn(command, [...args], options);
  },
};

export function currentHostPlatform(): HostPlatform {
  return {
    platform: toHostPlatformName(process.platform),
    env: process.env,
    homedir: os.homedir(),
    cwd: process.cwd(),
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    nodeExecutable: process.execPath,
    commands: systemCommandRunner,
    clock: systemClock,
  };
}

export function createHostPlatform(overrides: Partial<HostPlatform> = {}): HostPlatform {
  return { ...currentHostPlatform(), ...overrides };
}
