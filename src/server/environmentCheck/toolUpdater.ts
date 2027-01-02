import crypto from 'node:crypto';
import {
  MANAGED_BINARY_NAMES,
  type ManagedBinaryName,
  type ToolUpdateSnapshot,
  type ToolCheck,
} from '../../shared/types.js';
import { isoNow } from '../clock.js';
import { CodedError } from '../codedError.js';
import { runStreamed, type HostPlatform } from '../hostPlatform.js';
import type { ToolExecutionGate } from '../toolExecutionGate.js';
import type { ToolInstallPlan } from './installSource.js';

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
  toolGate: ToolExecutionGate;
  probe: (tool: ManagedBinaryName) => Promise<{ check: ToolCheck; plan: ToolInstallPlan | null }>;
}

export interface ToolUpdater {
  getSnapshot(): ToolUpdateSnapshot | null;
  start(rawTool: unknown): Promise<ToolUpdateSnapshot>;
  cancel(): Promise<ToolUpdateSnapshot>;
  subscribe(listener: (update: ToolUpdateSnapshot | null) => void): () => void;
  shutdown(): Promise<void>;
}

function isManagedBinaryName(value: unknown): value is ManagedBinaryName {
  return typeof value === 'string' && MANAGED_BINARY_NAMES.some((name) => name === value);
}

export function createToolUpdater(deps: ToolUpdaterDeps): ToolUpdater {
  const { hostPlatform, toolGate, probe } = deps;
  const { clock } = hostPlatform;
  const listeners = new Set<(update: ToolUpdateSnapshot | null) => void>();
  let current: ToolUpdateSnapshot | null = null;
  let stopped = false;
  let active: { controller: AbortController; done: Promise<ToolUpdateSnapshot> } | null = null;

  const cloneCurrent = (): ToolUpdateSnapshot | null => (current ? structuredClone(current) : null);

  const emit = () => {
    for (const listener of listeners) listener(cloneCurrent());
  };
  return {
    getSnapshot: cloneCurrent,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async start(rawTool) {
      if (!isManagedBinaryName(rawTool)) {
        throw new ToolUpdateNotSupportedError('请选择要更新的工具（yt-dlp 或 ffmpeg）。');
      }
      const permit = await toolGate.tryUpdate();
      if (permit.kind === 'update') throw new ToolUpdateBusyError('已有工具更新正在运行，请等待完成后再试。');
      if (permit.kind === 'stage')
        throw new ToolUpdateBusyError('当前有解析、下载或导出任务正在运行，请等待完成后再更新工具。');
      try {
        const { check, plan } = await probe(rawTool);
        if (stopped) throw new ToolUpdateBusyError('服务正在关闭。');
        if (!check.available || !plan) {
          throw new ToolUpdateNotSupportedError(`未检测到 ${rawTool}，无法运行更新。`);
        }
        if (!check.outdated) {
          throw new ToolUpdateNotSupportedError(`${rawTool} 当前无需更新。`);
        }
        if (!plan.canAutoUpdate || !plan.exec) {
          throw new ToolUpdateNotSupportedError(
            plan.upgradeNote ||
              `当前安装方式（${plan.installSource.label}）不支持在网页内自动更新，请在终端手动运行更新命令。`,
          );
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

        const controller = new AbortController();
        current = snapshot;
        const done = runStreamed(hostPlatform, plan.exec.command, plan.exec.args, {
          signal: controller.signal,
          timeoutMs: UPDATE_TIMEOUT_MS,
          maxOutputChars: MAX_OUTPUT_CHARS,
          onChunk(_text, _stream, output) {
            snapshot.output = output;
            emit();
          },
        }).then((result) => {
          active = null;
          permit.release();
          snapshot.finishedAt = isoNow(clock);
          snapshot.status = 'failed';
          switch (result.kind) {
            case 'spawn_error': {
              const message = result.error.message;
              snapshot.output = [result.output, message].filter(Boolean).join('\n').slice(-MAX_OUTPUT_CHARS);
              snapshot.errorMessage = '无法启动更新命令：' + message;
              break;
            }
            case 'cancelled':
              snapshot.status = 'cancelled';
              snapshot.errorMessage = '已取消工具更新。';
              break;
            case 'timed_out':
              snapshot.errorMessage = '工具更新超时，请尝试在终端手动运行更新命令。';
              break;
            case 'exited':
              if (result.exitCode === 0) snapshot.status = 'succeeded';
              else
                snapshot.errorMessage = `更新命令执行失败（退出码 ${result.exitCode ?? '未知'}），请查看输出或在终端手动运行。`;
          }
          emit();
          return structuredClone(snapshot);
        });
        active = { controller, done };
        emit();
        return structuredClone(snapshot);
      } catch (error) {
        if (!active) permit.release();
        throw error;
      }
    },

    async cancel() {
      if (!active) throw new ToolUpdateNotRunningError();
      active.controller.abort();
      return active.done;
    },

    async shutdown() {
      stopped = true;
      if (active) {
        active.controller.abort();
        await active.done;
      }
      listeners.clear();
    },
  };
}
