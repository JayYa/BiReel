import type { ExecFileOptions, SpawnOptions } from 'node:child_process';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CommandRunner } from '../../src/server/hostPlatform.js';
import { createFakeChildProcess } from './fakeHostPlatform.js';

type YtDlpAction = 'inspect' | 'download' | 'cookieTest' | 'version' | 'unknown';

type YtDlpCookiesArg =
  | {
      kind: 'file';
      path: string;
      content: string | null;
    }
  | { kind: 'browser'; browser: string };

interface YtDlpSubtitleArgs {
  origin: 'manual' | 'auto';
  langs: string | undefined;
  format: string | undefined;
}

export interface YtDlpCall {
  action: YtDlpAction;
  via: 'execFile' | 'spawn';
  command: string;
  argv: string[];
  cwd: string | undefined;
  url: string | undefined;
  inspectionSnapshotPath: string | undefined;
  cookies: YtDlpCookiesArg | undefined;
  jsRuntime: string | undefined;
  ffmpegLocation: string | undefined;
  outputTemplate: string | undefined;
  mergeOutputFormat: string | undefined;
  format: string | undefined;
  subtitles: YtDlpSubtitleArgs | undefined;
}

type FakeYtDlpOutputLine = { stream: 'stdout' | 'stderr'; text: string };

interface FakeYtDlpResponse {
  json?: unknown;
  stdout?: string;
  stderr?: string;
  lines?: FakeYtDlpOutputLine[];
  files?: Record<string, string | Uint8Array>;
  exitCode?: number;
}

interface FakeYtDlpContext {
  signal: AbortSignal;
  waitForAbort(): Promise<void>;
  outputPath(ext: string): string;
  print(text: string, stream?: 'stdout' | 'stderr'): Promise<void>;
}

export type FakeYtDlpHandler = (
  call: YtDlpCall,
  ctx: FakeYtDlpContext,
) => FakeYtDlpResponse | void | Promise<FakeYtDlpResponse | void>;

export type FakeYtDlpHandlers = Partial<Record<YtDlpAction, FakeYtDlpHandler>>;

export interface FakeYtDlp {
  readonly calls: YtDlpCall[];
  on(action: YtDlpAction, handler: FakeYtDlpHandler): void;
  wrap(fallback: CommandRunner): CommandRunner;
}

const DEFAULT_HANDLERS: Required<Omit<FakeYtDlpHandlers, 'inspect' | 'download' | 'unknown'>> = {
  cookieTest: () => ({ stdout: 'jNQXAC9IVRw\n' }),
  version: () => ({ stdout: '2026.08.19\n' }),
};

function isYtDlpCommand(command: string): boolean {
  const base = command.split(/[\\/]/).pop() ?? command;
  return /^yt-dlp(\.exe)?$/i.test(base);
}

function takeValue(argv: readonly string[], flag: string): string | undefined {
  const end = argv.indexOf('--');
  const options = end === -1 ? argv : argv.slice(0, end);
  let value: string | undefined;
  options.forEach((arg, i) => {
    if (arg === flag && options[i - 1] !== flag) {
      value = options[i + 1];
    } else if (arg.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1);
    }
  });
  return value;
}

function hasFlag(argv: readonly string[], flag: string): boolean {
  const end = argv.indexOf('--');
  return (end === -1 ? argv : argv.slice(0, end)).includes(flag);
}

function readCookieFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function parseYtDlpArgv(
  command: string,
  argv: readonly string[],
  meta: { via: 'execFile' | 'spawn'; cwd?: string },
): YtDlpCall {
  const separator = argv.indexOf('--');
  const positional = separator === -1 ? [] : argv.slice(separator + 1);
  const cookieFile = takeValue(argv, '--cookies');
  const cookieBrowser = takeValue(argv, '--cookies-from-browser');
  const cookies: YtDlpCookiesArg | undefined =
    cookieFile !== undefined
      ? { kind: 'file', path: cookieFile, content: readCookieFile(cookieFile) }
      : cookieBrowser !== undefined
        ? { kind: 'browser', browser: cookieBrowser }
        : undefined;

  const writeSubs = hasFlag(argv, '--write-subs');
  const writeAutoSubs = hasFlag(argv, '--write-auto-subs');
  const subtitles: YtDlpSubtitleArgs | undefined =
    writeSubs || writeAutoSubs
      ? {
          origin: writeSubs ? 'manual' : 'auto',
          langs: takeValue(argv, '--sub-langs'),
          format: takeValue(argv, '--sub-format'),
        }
      : undefined;

  let action: YtDlpAction = 'unknown';
  if (hasFlag(argv, '--version')) action = 'version';
  else if (hasFlag(argv, '--dump-single-json')) action = 'inspect';
  else if (hasFlag(argv, '--skip-download')) action = 'cookieTest';
  else if (takeValue(argv, '-o') !== undefined) action = 'download';

  return {
    action,
    via: meta.via,
    command,
    argv: [...argv],
    cwd: meta.cwd,
    url: positional[0],
    inspectionSnapshotPath: takeValue(argv, '--load-info-json'),
    cookies,
    jsRuntime: takeValue(argv, '--js-runtimes'),
    ffmpegLocation: takeValue(argv, '--ffmpeg-location'),
    outputTemplate: takeValue(argv, '-o'),
    mergeOutputFormat: takeValue(argv, '--merge-output-format'),
    format: takeValue(argv, '-f'),
    subtitles,
  };
}

function outputDir(call: YtDlpCall): string {
  if (call.outputTemplate) {
    return path.dirname(path.resolve(call.cwd ?? '.', call.outputTemplate));
  }
  return call.cwd ?? process.cwd();
}

async function writeFiles(call: YtDlpCall, files: FakeYtDlpResponse['files']): Promise<void> {
  if (!files) return;
  const dir = outputDir(call);
  for (const [name, content] of Object.entries(files)) {
    const target = path.isAbsolute(name) ? name : path.join(dir, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
}

function collectOutput(response: FakeYtDlpResponse): FakeYtDlpOutputLine[] {
  const out: FakeYtDlpOutputLine[] = [...(response.lines ?? [])];
  if (response.json !== undefined) {
    out.push({ stream: 'stdout', text: JSON.stringify(response.json) });
  }
  return out;
}

function abortError(): Error {
  return Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
}

export function createFakeYtDlp(initial: FakeYtDlpHandlers = {}): FakeYtDlp {
  const calls: YtDlpCall[] = [];
  const handlers: FakeYtDlpHandlers = { ...DEFAULT_HANDLERS, ...initial };
  const spawned = new Map<number, AbortController>();

  function makeContext(
    call: YtDlpCall,
    controller: AbortController,
    print: (line: FakeYtDlpOutputLine) => Promise<void>,
  ): FakeYtDlpContext {
    return {
      print: (text, stream = 'stdout') => print({ stream, text }),
      signal: controller.signal,
      waitForAbort: () =>
        new Promise<void>((resolve) => {
          if (controller.signal.aborted) resolve();
          else controller.signal.addEventListener('abort', () => resolve(), { once: true });
        }),
      outputPath: (ext) =>
        path.resolve(call.cwd ?? '.', (call.outputTemplate ?? '%(id)s.%(ext)s').replace('%(ext)s', ext)),
    };
  }

  async function run(
    call: YtDlpCall,
    controller: AbortController,
    print: (line: FakeYtDlpOutputLine) => Promise<void>,
  ): Promise<FakeYtDlpResponse> {
    calls.push(call);
    const handler = handlers[call.action];
    if (!handler) {
      return {
        stderr: `ERROR: fake yt-dlp has no handler for action "${call.action}": ${call.argv.join(' ')}\n`,
        exitCode: 1,
      };
    }
    const response = (await handler(call, makeContext(call, controller, print))) ?? {};
    await writeFiles(call, response.files);
    return response;
  }

  return {
    calls,
    on(action, handler) {
      handlers[action] = handler;
    },
    wrap(fallback) {
      return {
        async execFile(command: string, args: readonly string[], options: ExecFileOptions) {
          if (!isYtDlpCommand(command)) {
            return fallback.execFile(command, args, options);
          }
          const call = parseYtDlpArgv(command, args, {
            via: 'execFile',
            cwd: options.cwd === undefined ? undefined : String(options.cwd),
          });
          const controller = new AbortController();
          const external = options.signal;
          const onAbort = () => controller.abort();
          if (external?.aborted) controller.abort();
          external?.addEventListener('abort', onAbort, { once: true });
          const printed: FakeYtDlpOutputLine[] = [];
          try {
            const response = await run(call, controller, async (line) => {
              printed.push(line);
            });
            if (controller.signal.aborted) throw abortError();
            const lines = [...printed, ...collectOutput(response)];
            const stdout =
              lines
                .filter((l) => l.stream === 'stdout')
                .map((l) => `${l.text}\n`)
                .join('') + (response.stdout ?? '');
            const stderr =
              lines
                .filter((l) => l.stream === 'stderr')
                .map((l) => `${l.text}\n`)
                .join('') + (response.stderr ?? '');
            const exitCode = response.exitCode ?? 0;
            if (exitCode !== 0) {
              throw Object.assign(new Error(`Command failed: ${command} ${args.join(' ')}\n${stderr}`), {
                code: exitCode,
                stdout,
                stderr,
              });
            }
            return { stdout, stderr };
          } finally {
            external?.removeEventListener('abort', onAbort);
          }
        },
        spawn(command: string, args: readonly string[], options: SpawnOptions) {
          if (!isYtDlpCommand(command)) {
            const taskkillPid = parseTaskkillPid(command, args);
            const target = taskkillPid === undefined ? undefined : spawned.get(taskkillPid);
            if (target && taskkillPid !== undefined) {
              target.abort();
              const killer = createFakeChildProcess(9000 + taskkillPid);
              process.nextTick(() => killer.finish(0));
              return killer;
            }
            return fallback.spawn(command, args, options);
          }
          const call = parseYtDlpArgv(command, args, {
            via: 'spawn',
            cwd: options.cwd === undefined ? undefined : String(options.cwd),
          });
          const pid = 5000 + calls.length;
          const controller = new AbortController();
          const child = createFakeChildProcess(pid, { onKill: () => controller.abort() });
          spawned.set(pid, controller);
          (async () => {
            let exitCode: number;
            const write = (line: FakeYtDlpOutputLine) => {
              if (line.stream === 'stdout') child.writeStdout(`${line.text}\n`);
              else child.writeStderr(`${line.text}\n`);
            };
            try {
              const response = await run(call, controller, async (line) => {
                write(line);
                await new Promise<void>((resolve) => setImmediate(resolve));
              });
              for (const line of collectOutput(response)) {
                write(line);
                await new Promise<void>((resolve) => setImmediate(resolve));
              }
              if (response.stdout) child.writeStdout(response.stdout);
              if (response.stderr) child.writeStderr(response.stderr);
              exitCode = response.exitCode ?? (controller.signal.aborted ? 1 : 0);
            } catch (error) {
              child.writeStderr(`ERROR: fake yt-dlp handler threw: ${String(error)}\n`);
              exitCode = 1;
            }
            spawned.delete(pid);
            child.finish(exitCode);
          })().catch(() => child.finish(1));
          return child;
        },
      };
    },
  };
}

function parseTaskkillPid(command: string, args: readonly string[]): number | undefined {
  const base = (command.split(/[\\/]/).pop() ?? command).toLowerCase();
  if (base !== 'taskkill.exe' && base !== 'taskkill') return undefined;
  const pidIndex = args.indexOf('/pid');
  if (pidIndex === -1) return undefined;
  const pid = Number(args[pidIndex + 1]);
  return Number.isFinite(pid) ? pid : undefined;
}

export const NO_SUBTITLE_VIDEO_JSON = JSON.stringify({
  id: 'jNQXAC9IVRw',
  title: 'Silent Nature Footage',
  channel: 'Nature 4K',
  thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
  duration: 95,
  formats: [
    { format_id: '22', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 720, fps: 30, filesize: 20_000_000 },
  ],
  subtitles: {},
  automatic_captions: {},
});
