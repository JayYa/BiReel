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

export const systemCommandRunner: CommandRunner = {
  async execFile(command, args, options) {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      ...options,
      encoding: 'utf8',
    });
    return { stdout, stderr };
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
