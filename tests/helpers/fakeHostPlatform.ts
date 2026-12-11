import { ChildProcess, type ExecFileOptions, type SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import {
  createHostPlatform,
  type CommandRunner,
  type HostPlatform,
  type HostPlatformName,
} from '../../src/server/hostPlatform.js';

interface RecordedCommand {
  kind: 'execFile' | 'spawn';
  command: string;
  args: string[];
  options: ExecFileOptions | SpawnOptions;
}

export interface FakeChildProcess extends ChildProcess {
  readonly stdin: PassThrough;
  readonly killSignals: Array<NodeJS.Signals | number | undefined>;
  readonly stdinChunks: string[];
  finish(code: number): void;
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}

export function createFakeChildProcess(
  pid = 4242,
  hooks: { onKill?: (signal?: NodeJS.Signals | number) => void } = {},
): FakeChildProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdinChunks: string[] = [];
  stdin.on('data', (chunk: Buffer | string) => {
    stdinChunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
  });
  const state: { exitCode: number | null; killed: boolean } = { exitCode: null, killed: false };
  const killSignals: Array<NodeJS.Signals | number | undefined> = [];
  const child = Object.assign(new ChildProcess(), {
    pid,
    stdin,
    stdout,
    stderr,
    stdinChunks,
    killSignals,
    kill(signal?: NodeJS.Signals | number) {
      killSignals.push(signal);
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
      child.emit('close', code);
    },
  });
  Object.defineProperty(child, 'exitCode', { get: () => state.exitCode });
  Object.defineProperty(child, 'killed', { get: () => state.killed });
  process.nextTick(() => child.emit('spawn'));
  return child;
}

export interface FakeCommandRunner extends CommandRunner {
  readonly commands: RecordedCommand[];
  readonly children: FakeChildProcess[];
}

export function createFakeCommandRunner(
  handlers: {
    execFile?: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  } = {},
): FakeCommandRunner {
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

const DEFAULT_FAKE_COMMANDS = new WeakSet<CommandRunner>();

export function isDefaultFakeCommandRunner(runner: CommandRunner): boolean {
  return DEFAULT_FAKE_COMMANDS.has(runner);
}

export function createFakeHostPlatform(
  platform: HostPlatformName,
  overrides: Partial<Omit<HostPlatform, 'platform' | 'commands'>> & { commands?: FakeCommandRunner } = {},
): HostPlatform & { commands: FakeCommandRunner } {
  const commands = overrides.commands ?? createFakeCommandRunner();
  if (!overrides.commands) {
    DEFAULT_FAKE_COMMANDS.add(commands);
  }
  const host = createHostPlatform({
    platform,
    env: {},
    homedir: platform === 'win32' ? 'C:\\Users\\tester' : '/home/tester',
    locale: 'zh-CN',
    nodeExecutable: platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/usr/local/bin/node',
    ...overrides,
    commands,
  });
  return { ...host, commands };
}
