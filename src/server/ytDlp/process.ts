import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { HostPlatform } from '../hostPlatform.js';

const MAX_CAPTURED_LOG_CHARS = 256 * 1024;

export interface StreamedRun {
  exitCode: number;
  output: string;
}

function appendBounded(current: string, addition: string): string {
  const combined = current + addition;
  return combined.length <= MAX_CAPTURED_LOG_CHARS
    ? combined
    : combined.slice(combined.length - MAX_CAPTURED_LOG_CHARS);
}

function terminateTree(host: HostPlatform, child: ChildProcess): void {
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

export function runStreamed(
  host: HostPlatform,
  command: string,
  argv: readonly string[],
  options: { cwd?: string; signal?: AbortSignal; onLine: (line: string) => void },
): Promise<StreamedRun> {
  const { signal, onLine } = options;
  return new Promise<StreamedRun>((resolve, reject) => {
    const child = host.commands.spawn(command, argv, { cwd: options.cwd, windowsHide: true });
    let output = '';
    const streams = {
      stdout: { decoder: new StringDecoder('utf8'), remainder: '' },
      stderr: { decoder: new StringDecoder('utf8'), remainder: '' },
    };

    const emit = (line: string) => {
      if (line.trim()) onLine(line);
    };
    const handleText = (stream: keyof typeof streams, text: string) => {
      output = appendBounded(output, text);
      const state = streams[stream];
      const lines = (state.remainder + text).split(/\r\n|\n|\r/);
      state.remainder = lines.pop() ?? '';
      lines.forEach(emit);
    };

    const onAbort = () => terminateTree(host, child);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => handleText('stdout', streams.stdout.decoder.write(chunk)));
    child.stderr?.on('data', (chunk: Buffer) => handleText('stderr', streams.stderr.decoder.write(chunk)));

    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code: number | null) => {
      signal?.removeEventListener('abort', onAbort);
      for (const state of Object.values(streams)) {
        const flushed = state.decoder.end();
        if (flushed) output = appendBounded(output, flushed);
        emit(state.remainder + flushed);
      }
      resolve({ exitCode: code ?? 1, output });
    });
  });
}
