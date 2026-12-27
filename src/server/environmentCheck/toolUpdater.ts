import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import type { Response } from 'express';
import {
  MANAGED_BINARY_NAMES,
  type ManagedBinaryName,
  type ToolUpdateSnapshot,
  type ToolUpdateSseEvent,
} from '../../shared/types.js';
import { isoNow, type ClockTimer } from '../clock.js';
import { CodedError } from '../codedError.js';
import { terminateTree, type HostPlatform } from '../hostPlatform.js';
import type { EnvironmentCheck } from './index.js';
import { detectToolInstallPlan } from './installSource.js';

const UPDATE_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_CHARS = 32_768;

export class ToolUpdateBusyError extends CodedError<'TOOL_UPDATE_BUSY'> {
  constructor(message: string) {
    super('TOOL_UPDATE_BUSY', message);
  }
}

export class ToolUpdateNotSupportedError extends CodedError<'TOOL_UPDATE_NOT_SUPPORTED'> {
  constructor(message: string) {
    super('TOOL_UPDATE_NOT_SUPPORTED', message);
  }
}

export class ToolUpdateNotRunningError extends CodedError<'TOOL_UPDATE_NOT_RUNNING'> {
  constructor() {
    super('TOOL_UPDATE_NOT_RUNNING', '当前没有正在运行的工具更新。');
  }
}

export interface ToolUpdaterDeps {
  hostPlatform: HostPlatform;
  environmentCheck: EnvironmentCheck;
  hasActiveToolStage: () => Promise<boolean>;
}

export interface ToolUpdater {
  getSnapshot(): ToolUpdateSnapshot | null;
  isRunning(): boolean;
  start(rawTool: unknown): Promise<ToolUpdateSnapshot>;
  cancel(): Promise<ToolUpdateSnapshot>;
  attachSseClient(res: Response): void;
  shutdown(): Promise<void>;
}

function isManagedBinaryName(value: unknown): value is ManagedBinaryName {
  return typeof value === 'string' && MANAGED_BINARY_NAMES.some((name) => name === value);
}

function appendBounded(current: string, chunk: string): string {
  const combined = current + chunk;
  return combined.length > MAX_OUTPUT_CHARS ? combined.slice(combined.length - MAX_OUTPUT_CHARS) : combined;
}

export function createToolUpdater(deps: ToolUpdaterDeps): ToolUpdater {
  const { hostPlatform, environmentCheck, hasActiveToolStage } = deps;
  const { clock } = hostPlatform;
  const sseClients = new Set<Response>();
  let current: ToolUpdateSnapshot | null = null;
  let starting = false;
  let activeChild: ChildProcess | null = null;
  let activeDone: Promise<ToolUpdateSnapshot> | null = null;
  let activeTimer: ClockTimer | null = null;
  let cancelRequested = false;
  let timedOut = false;

  const cloneCurrent = (): ToolUpdateSnapshot | null => (current ? structuredClone(current) : null);

  const writeSse = (res: Response, event: ToolUpdateSseEvent) => {
    if (!res.writableEnded) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };

  const emit = () => {
    const event: ToolUpdateSseEvent = { type: 'tool_update', update: cloneCurrent() };
    for (const client of sseClients) {
      if (client.writableEnded) sseClients.delete(client);
      else writeSse(client, event);
    }
  };

  return {
    getSnapshot: cloneCurrent,

    isRunning: () => starting || activeChild !== null,

    attachSseClient(res) {
      sseClients.add(res);
      res.on('close', () => sseClients.delete(res));
      writeSse(res, { type: 'tool_update', update: cloneCurrent() });
    },

    async start(rawTool) {
      if (!isManagedBinaryName(rawTool)) {
        throw new ToolUpdateNotSupportedError('请选择要更新的工具（yt-dlp 或 ffmpeg）。');
      }
      if (starting || activeChild !== null) {
        throw new ToolUpdateBusyError('已有工具更新正在运行，请等待完成后再试。');
      }
      starting = true;
      try {
        if (await hasActiveToolStage()) {
          throw new ToolUpdateBusyError('当前有解析、下载或导出任务正在运行，请等待完成后再更新工具。');
        }
        const envCheck = await environmentCheck.run({ refreshLatestRelease: false });
        const check = rawTool === 'yt-dlp' ? envCheck.ytDlp : envCheck.ffmpeg;
        if (!check.available) {
          throw new ToolUpdateNotSupportedError(`未检测到 ${rawTool}，无法运行更新。`);
        }
        if (!check.outdated) {
          throw new ToolUpdateNotSupportedError(`${rawTool} 当前无需更新。`);
        }
        const plan = await detectToolInstallPlan(hostPlatform.platform, hostPlatform.env, rawTool, check.resolvedPath);
        if (!plan.canAutoUpdate || !plan.exec) {
          throw new ToolUpdateNotSupportedError(
            plan.upgradeNote ||
              `当前安装方式（${plan.installSource.label}）不支持在网页内自动更新，请在终端手动运行更新命令。`,
          );
        }

        if (await hasActiveToolStage()) {
          throw new ToolUpdateBusyError('当前有解析、下载或导出任务正在运行，请等待完成后再更新工具。');
        }

        const snapshot: ToolUpdateSnapshot = {
          id: crypto.randomUUID(),
          tool: rawTool,
          installSource: plan.installSource,
          status: 'running',
          commandDisplay: plan.upgradeCommand ?? `${plan.exec.command} ${plan.exec.args.join(' ')}`,
          output: '',
          errorMessage: null,
          startedAt: isoNow(clock),
          finishedAt: null,
        };

        cancelRequested = false;
        timedOut = false;
        const child = hostPlatform.commands.spawn(plan.exec.command, [...plan.exec.args], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        current = snapshot;
        activeChild = child;

        activeTimer = clock.setTimeout(() => {
          timedOut = true;
          terminateTree(hostPlatform, child);
        }, UPDATE_TIMEOUT_MS);

        const done = Promise.withResolvers<ToolUpdateSnapshot>();
        activeDone = done.promise;

        let settled = false;
        const settle = (status: ToolUpdateSnapshot['status'], errorMessage: string | null) => {
          if (settled) return;
          settled = true;
          activeTimer?.cancel();
          activeTimer = null;
          activeChild = null;
          activeDone = null;
          snapshot.status = status;
          snapshot.errorMessage = errorMessage;
          snapshot.finishedAt = isoNow(clock);
          emit();
          done.resolve(structuredClone(snapshot));
        };

        const onChunk = (chunk: Buffer | string) => {
          const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          if (!text) return;
          snapshot.output = appendBounded(snapshot.output, text);
          emit();
        };
        child.stdout?.on('data', onChunk);
        child.stderr?.on('data', onChunk);

        child.once('error', (err) => {
          const message = Error.isError(err) ? err.message : String(err);
          snapshot.output = appendBounded(snapshot.output, `${snapshot.output ? '\n' : ''}${message}`);
          settle('failed', `无法启动更新命令：${message}`);
        });

        child.once('close', (code) => {
          if (cancelRequested) {
            settle('cancelled', '已取消工具更新。');
          } else if (timedOut) {
            settle('failed', '工具更新超时，请尝试在终端手动运行更新命令。');
          } else if (code === 0) {
            settle('succeeded', null);
          } else {
            settle('failed', `更新命令执行失败（退出码 ${code ?? '未知'}），请查看输出或在终端手动运行。`);
          }
        });

        emit();
        return structuredClone(snapshot);
      } finally {
        starting = false;
      }
    },

    async cancel() {
      if (!activeChild || !activeDone || current?.status !== 'running') {
        throw new ToolUpdateNotRunningError();
      }
      cancelRequested = true;
      terminateTree(hostPlatform, activeChild);
      return activeDone;
    },

    async shutdown() {
      if (activeChild && activeDone) {
        cancelRequested = true;
        terminateTree(hostPlatform, activeChild);
        await activeDone;
      }
      sseClients.clear();
    },
  };
}
