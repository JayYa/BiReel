import { execFile, spawn, type ChildProcess, type ExecFileOptions, type SpawnOptions } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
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

function terminateTree(host: Pick<HostPlatform, 'platform' | 'commands'>, child: ChildProcess): void {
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

type StreamName = 'stdout' | 'stderr';
interface StreamOptions {
  signal: AbortSignal;
  timeoutMs?: number;
  cwd?: string;
  maxOutputChars?: number;
  onChunk?: (text: string, stream: StreamName, output: string) => void;
  onLine?: (line: string, stream: StreamName) => void;
}

function captureStream(
  child: ChildProcess,
  name: StreamName,
  onText: (text: string) => void,
  onLine: StreamOptions['onLine'],
) {
  const decoder = new StringDecoder('utf8');
  let remainder = '';
  let afterCR = false;
  function consume(text: string) {
    if (!text) return;
    onText(text);
    if (!onLine) return;
    const input = afterCR && text.startsWith('\n') ? text.slice(1) : text;
    afterCR = text.endsWith('\r');
    const parts = input.split(/\r\n|\r|\n/);
    if (parts.length === 1) {
      remainder += input;
      return;
    }
    onLine(remainder + parts[0], name);
    remainder = parts.pop() ?? '';
    for (const line of parts.slice(1)) onLine(line, name);
  }
  const read = (chunk: Buffer | string) => consume(typeof chunk === 'string' ? chunk : decoder.write(chunk));
  child[name]?.on('data', read);
  return () => {
    child[name]?.off('data', read);
    consume(decoder.end());
    if (remainder) onLine?.(remainder, name);
  };
}

type StreamEnd =
  | { kind: 'exited'; exitCode: number | null }
  | { kind: 'cancelled' | 'timed_out' }
  | { kind: 'spawn_error'; error: Error };

export async function runStreamed(
  host: HostPlatform,
  command: string,
  args: readonly string[],
  options: StreamOptions,
): Promise<StreamEnd & { output: string; stderr: string }> {
  const { signal, maxOutputChars = 32_768 } = options;
  const tail = (text: string) => text.slice(Math.max(0, text.length - maxOutputChars));
  if (signal.aborted) return { kind: 'cancelled', output: '', stderr: '' };
  let child: ChildProcess;
  try {
    child = host.commands.spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    return {
      kind: 'spawn_error',
      error: Error.isError(error) ? error : new Error(String(error)),
      output: '',
      stderr: '',
    };
  }
  let output = '',
    stderr = '';
  const capture = (name: StreamName) =>
    captureStream(
      child,
      name,
      (text) => {
        output = tail(output + text);
        if (name === 'stderr') stderr = tail(stderr + text);
        options.onChunk?.(text, name, output);
      },
      options.onLine,
    );
  const stdoutEnd = capture('stdout');
  const stderrEnd = capture('stderr');
  return new Promise((resolve) => {
    let reason: 'cancelled' | 'timed_out' | undefined;
    function stop(kind: 'cancelled' | 'timed_out') {
      if (reason) return;
      reason = kind;
      terminateTree(host, child);
    }
    const abort = () => stop('cancelled');
    signal.addEventListener('abort', abort, { once: true });
    const timer =
      options.timeoutMs === undefined ? undefined : host.clock.setTimeout(() => stop('timed_out'), options.timeoutMs);
    const close = (exitCode: number | null) => finish(reason ? { kind: reason } : { kind: 'exited', exitCode });
    const fail = (error: Error) => finish({ kind: 'spawn_error', error });
    child.once('close', close);
    child.once('error', fail);
    function finish(end: StreamEnd) {
      child.off('close', close);
      child.off('error', fail);
      timer?.cancel();
      signal.removeEventListener('abort', abort);
      stdoutEnd();
      stderrEnd();
      resolve({ ...end, output, stderr });
    }
  });
}
