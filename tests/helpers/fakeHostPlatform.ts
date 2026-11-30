import type { ChildProcess, ExecFileOptions, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  createHostPlatform,
  type CommandRunner,
  type HostPlatform,
  type HostPlatformName,
} from '../../src/server/hostPlatform.js';

export interface RecordedCommand {
  kind: 'execFile' | 'spawn';
  command: string;
  args: string[];
  options: ExecFileOptions | SpawnOptions;
}

export interface FakeChildProcess extends ChildProcess {
  readonly killSignals: Array<NodeJS.Signals | number | undefined>;
  finish(code: number): void;
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}

export function createFakeChildProcess(
  pid = 4242,
  hooks: { onKill?: (signal?: NodeJS.Signals | number) => void } = {},
): FakeChildProcess {
  const emitter = new EventEmitter() as FakeChildProcess & {
    killSignals: Array<NodeJS.Signals | number | undefined>;
  };
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const state: { exitCode: number | null; killed: boolean } = { exitCode: null, killed: false };
  Object.assign(emitter, {
    pid,
    stdout,
    stderr,
    killSignals: [],
    kill(signal?: NodeJS.Signals | number) {
      emitter.killSignals.push(signal);
      state.killed = true;
      hooks.onKill?.(signal);
      return true;
    },
    writeStdout(text: string) {
      stdout.write(text);
    },
    writeStderr(text: string) {
      stderr.write(text);
    },
    unref() {},
    finish(code: number) {
      state.exitCode = code;
      stdout.end();
      stderr.end();
      emitter.emit('close', code);
    },
  });
  Object.defineProperty(emitter, 'exitCode', { get: () => state.exitCode });
  Object.defineProperty(emitter, 'killed', { get: () => state.killed });
  process.nextTick(() => emitter.emit('spawn'));
  return emitter;
}

export interface FakeCommandRunner extends CommandRunner {
  readonly commands: RecordedCommand[];
  readonly children: FakeChildProcess[];
}

export function createFakeCommandRunner(handlers: {
  execFile?: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
} = {}): FakeCommandRunner {
  const commands: RecordedCommand[] = [];
  const children: FakeChildProcess[] = [];
  return {
    commands,
    children,
    async execFile(command, args, options) {
      commands.push({ kind: 'execFile', command, args: [...args], options });
      if (handlers.execFile) {
        return handlers.execFile(command, [...args]);
      }
      const err = Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
      throw err;
    },
    spawn(command, args, options) {
      commands.push({ kind: 'spawn', command, args: [...args], options });
      const child = createFakeChildProcess(4242 + children.length);
      children.push(child);
      return child;
    },
  };
}

export function createFakeHostPlatform(
  platform: HostPlatformName,
  overrides: Partial<Omit<HostPlatform, 'platform'>> = {},
): HostPlatform & { commands: FakeCommandRunner } {
  const commands =
    (overrides.commands as FakeCommandRunner | undefined) ?? createFakeCommandRunner();
  return createHostPlatform({
    platform,
    env: {},
    homedir: platform === 'win32' ? 'C:\\Users\\tester' : '/home/tester',
    nodeExecutable:
      platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/usr/local/bin/node',
    ...overrides,
    commands,
  }) as HostPlatform & { commands: FakeCommandRunner };
}
