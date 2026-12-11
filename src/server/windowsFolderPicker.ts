import type { ChildProcess } from 'node:child_process';
import { isRecord } from '../shared/guards.js';
import type { ClockTimer } from './clock.js';
import type { FolderPickerLabelsByLocale } from './folderPickerLocale.js';
import type { HostPlatform } from './hostPlatform.js';
import { buildWindowsWorkerScript } from './windowsFolderPickerScript.js';

export const WINDOWS_PICKER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const DISPOSE_KILL_GRACE_MS = 1000;

interface WorkerResponse {
  id: number;
  cancelled?: boolean;
  path?: string | null;
  error?: string;
}

interface PendingRequest {
  id: number;
  resolve: (value: string | null) => void;
  reject: (reason: unknown) => void;
}

interface WorkerSession {
  child: ChildProcess;
  stdoutBuffer: string;
  stderrTail: string;
}

class WorkerCrashError extends Error {}

export interface WindowsFolderPicker {
  warmup(): void;
  pick(initialDir?: string): Promise<string | null>;
  dispose(): Promise<void>;
}

function parseWorkerResponse(line: string): WorkerResponse | null {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed) || typeof parsed.id !== 'number') return null;
    const response: WorkerResponse = { id: parsed.id };
    if (typeof parsed.cancelled === 'boolean') response.cancelled = parsed.cancelled;
    if (typeof parsed.path === 'string' || parsed.path === null) response.path = parsed.path;
    if (typeof parsed.error === 'string') response.error = parsed.error;
    return response;
  } catch {
    return null;
  }
}

export function createWindowsFolderPicker(host: HostPlatform, labels: FolderPickerLabelsByLocale): WindowsFolderPicker {
  const script = buildWindowsWorkerScript(labels);
  let session: WorkerSession | null = null;
  let pending: PendingRequest | null = null;
  let idleTimer: ClockTimer | null = null;
  let nextRequestId = 0;
  let disposed = false;

  const cancelIdleTimer = () => {
    idleTimer?.cancel();
    idleTimer = null;
  };

  const stopWorker = (child: ChildProcess, { forceKill }: { forceKill: boolean }) => {
    try {
      child.stdin?.end();
    } catch {
      return;
    }
    if (forceKill) {
      try {
        child.kill();
      } catch {
        return;
      }
      return;
    }
    const killTimer = host.clock.setTimeout(() => {
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill();
        } catch {
          return;
        }
      }
    }, DISPOSE_KILL_GRACE_MS);
    killTimer.unref();
    child.once('close', () => killTimer.cancel());
  };

  const scheduleIdleTimer = () => {
    cancelIdleTimer();
    if (!session || pending || disposed) return;
    const timer = host.clock.setTimeout(() => {
      idleTimer = null;
      if (!session || pending) return;
      const idleChild = session.child;
      session = null;
      stopWorker(idleChild, { forceKill: false });
    }, WINDOWS_PICKER_IDLE_TIMEOUT_MS);
    timer.unref();
    idleTimer = timer;
  };

  const failPendingFromWorker = (child: ChildProcess, reason: WorkerCrashError) => {
    if (session?.child !== child) return;
    session = null;
    cancelIdleTimer();
    const current = pending;
    if (current) {
      pending = null;
      current.reject(reason);
    }
  };

  const handleStdoutChunk = (child: ChildProcess, chunk: Buffer | string) => {
    if (session?.child !== child) return;
    session.stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newlineIndex = session.stdoutBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = session.stdoutBuffer.slice(0, newlineIndex).trim();
      session.stdoutBuffer = session.stdoutBuffer.slice(newlineIndex + 1);
      if (line.length > 0 && pending) {
        const response = parseWorkerResponse(line);
        if (response && response.id === pending.id) {
          const current = pending;
          pending = null;
          scheduleIdleTimer();
          if (response.error) {
            current.reject(new Error(response.error));
          } else if (response.cancelled || !response.path) {
            current.resolve(null);
          } else {
            current.resolve(response.path.trim() || null);
          }
        }
      }
      newlineIndex = session.stdoutBuffer.indexOf('\n');
    }
  };

  const ensureWorker = (): ChildProcess => {
    if (session && session.child.exitCode === null && !session.child.killed) {
      return session.child;
    }
    const child = host.commands.spawn(
      'powershell.exe',
      ['-NoProfile', '-NoLogo', '-NonInteractive', '-STA', '-Command', script],
      {
        env: { ...host.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const nextSession: WorkerSession = { child, stdoutBuffer: '', stderrTail: '' };
    session = nextSession;

    child.stdout?.on('data', (chunk: Buffer | string) => handleStdoutChunk(child, chunk));
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (session !== nextSession) return;
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      nextSession.stderrTail = `${nextSession.stderrTail}${text}`.slice(-1024);
    });
    child.stdin?.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err);
      failPendingFromWorker(child, new WorkerCrashError(message));
    });
    child.on('error', (err) => {
      const message = err instanceof Error ? err.message : String(err);
      failPendingFromWorker(child, new WorkerCrashError(message));
    });
    child.on('close', (code) => {
      const detail = nextSession.stderrTail.trim();
      const message = detail
        ? `Windows 文件夹选择器进程异常退出（退出码 ${code ?? 'unknown'}）：${detail}`
        : `Windows 文件夹选择器进程异常退出（退出码 ${code ?? 'unknown'}）`;
      failPendingFromWorker(child, new WorkerCrashError(message));
    });

    scheduleIdleTimer();
    return child;
  };

  const sendPickOnce = (initialDir?: string): Promise<string | null> => {
    const child = ensureWorker();
    cancelIdleTimer();
    nextRequestId += 1;
    const id = nextRequestId;
    const trimmed = initialDir?.trim();
    const payload = trimmed ? { id, initialDir: trimmed } : { id };

    return new Promise<string | null>((resolve, reject) => {
      pending = { id, resolve, reject };
      if (!child.stdin || child.stdin.writableEnded || child.stdin.destroyed) {
        failPendingFromWorker(child, new WorkerCrashError('Windows 文件夹选择器输入流不可用'));
        return;
      }
      child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8', (err) => {
        if (err && pending?.id === id) {
          failPendingFromWorker(child, new WorkerCrashError(err.message));
        }
      });
    });
  };

  return {
    warmup() {
      if (disposed) return;
      ensureWorker();
    },

    async pick(initialDir) {
      if (disposed) {
        throw new Error('Windows 文件夹选择器已停止');
      }
      try {
        return await sendPickOnce(initialDir);
      } catch (err) {
        if (disposed || !(err instanceof WorkerCrashError)) throw err;
        return await sendPickOnce(initialDir);
      }
    },

    async dispose() {
      disposed = true;
      cancelIdleTimer();
      const activeChild = session?.child ?? null;
      session = null;
      const hadPending = pending !== null;
      if (pending) {
        const current = pending;
        pending = null;
        current.reject(new Error('Windows 文件夹选择器已停止'));
      }
      if (activeChild) {
        stopWorker(activeChild, { forceKill: hadPending });
      }
    },
  };
}
