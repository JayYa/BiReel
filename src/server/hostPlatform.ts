import {
  execFile,
  spawn,
  type ChildProcess,
  type ExecFileOptions,
  type SpawnOptions,
} from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import type { HostPlatformName } from '../shared/types.js';

export type { HostPlatformName };

export type HostEnv = Readonly<Record<string, string | undefined>>;

/**
 * Replaceable process execution: every child process BiReel starts (binary probes,
 * executable lookup, folder picker, opening folders/browsers, downloads, process-tree
 * termination) goes through this, so tests can record commands instead of running them.
 */
export interface CommandRunner {
  execFile(
    command: string,
    args: readonly string[],
    options: ExecFileOptions,
  ): Promise<{ stdout: string; stderr: string }>;
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
}

/**
 * Host platform information: the single place platform, environment, home directory and
 * working directory are read from. Defaults to the real values of the current process.
 */
export interface HostPlatform {
  platform: HostPlatformName;
  env: HostEnv;
  homedir: string;
  /** Working directory of the server process (protected from VideoFolder deletion). */
  cwd: string;
  commands: CommandRunner;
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
    commands: systemCommandRunner,
  };
}

/** Builds host platform information, filling any omitted field from the current process. */
export function createHostPlatform(overrides: Partial<HostPlatform> = {}): HostPlatform {
  return { ...currentHostPlatform(), ...overrides };
}
