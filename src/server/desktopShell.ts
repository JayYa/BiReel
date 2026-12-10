import fs from 'node:fs/promises';
import type { HostPlatform } from './hostPlatform.js';
import { isRecord } from '../shared/guards.js';
import { CodedError } from './codedError.js';
import { FOLDER_PICKER_PROMPTS, resolveHostFolderPickerPrompt } from './folderPickerLocale.js';
import { createWindowsFolderPicker } from './windowsFolderPicker.js';

export interface DesktopShell {
  pickFolder(initialDir?: string): Promise<string | null>;
  warmupFolderPicker(): void;
  openFolder(folderPath: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
  dispose(): Promise<void>;
}

export const FOLDER_PICKER_UNAVAILABLE = 'FOLDER_PICKER_UNAVAILABLE';
export const FOLDER_PICKER_BUSY = 'FOLDER_PICKER_BUSY';

const FOLDER_PICKER_UNAVAILABLE_MESSAGE = '未检测到系统文件夹选择器（Linux 需安装 zenity 或 kdialog），请手动输入路径';
const FOLDER_PICKER_BUSY_MESSAGE = '已有文件夹选择窗口正在打开，请先完成或关闭当前窗口';

export class FolderPickerUnavailableError extends CodedError<typeof FOLDER_PICKER_UNAVAILABLE> {
  constructor(message = FOLDER_PICKER_UNAVAILABLE_MESSAGE) {
    super(FOLDER_PICKER_UNAVAILABLE, message);
  }
}

export class FolderPickerBusyError extends CodedError<typeof FOLDER_PICKER_BUSY> {
  constructor(message = FOLDER_PICKER_BUSY_MESSAGE) {
    super(FOLDER_PICKER_BUSY, message);
  }
}

function macosFolderPickerScript(prompt: string): string[] {
  const escaped = prompt.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return [
    'on run argv',
    `set promptText to "${escaped}"`,
    'if (count of argv) > 0 then',
    'return POSIX path of (choose folder with prompt promptText default location (POSIX file (item 1 of argv)))',
    'else',
    'return POSIX path of (choose folder with prompt promptText)',
    'end if',
    'end run',
  ];
}

const LINUX_PICKER_TOOLS = ['zenity', 'kdialog'] as const;

async function existingDirectory(dir: string | undefined): Promise<string | null> {
  const trimmed = dir?.trim();
  if (!trimmed) return null;
  try {
    return (await fs.stat(trimmed)).isDirectory() ? trimmed : null;
  } catch {
    return null;
  }
}

function errorCode(err: unknown): unknown {
  return isRecord(err) ? err.code : undefined;
}

function errorStderr(err: unknown): string {
  const stderr = isRecord(err) ? err.stderr : undefined;
  return typeof stderr === 'string' ? stderr.trim() : '';
}

function isOsascriptCancel(err: unknown): boolean {
  return errorCode(err) === 1 && /\(-128\)|User cancell?ed/i.test(errorStderr(err));
}

function isLinuxPickerCancel(err: unknown): boolean {
  return errorCode(err) === 1 && errorStderr(err) === '';
}

function stripTrailingSeparator(selected: string): string {
  return selected.length > 1 ? selected.replace(/\/+$/, '') : selected;
}

function toSelection(stdout: string): string | null {
  const selected = stdout.trim();
  return selected.length > 0 ? stripTrailingSeparator(selected) : null;
}

async function pickFolderMacOS(host: HostPlatform, initialDir?: string): Promise<string | null> {
  const startDir = await existingDirectory(initialDir);
  const prompt = resolveHostFolderPickerPrompt(host);
  const args = macosFolderPickerScript(prompt).flatMap((line) => ['-e', line]);
  if (startDir) args.push(startDir);
  try {
    const { stdout } = await host.commands.execFile('osascript', args, {
      maxBuffer: 1024 * 1024,
    });
    return toSelection(stdout);
  } catch (err) {
    if (isOsascriptCancel(err)) return null;
    throw err;
  }
}

function linuxPickerArgs(tool: (typeof LINUX_PICKER_TOOLS)[number], startDir: string, prompt: string): string[] {
  if (tool === 'zenity') {
    return ['--file-selection', '--directory', `--title=${prompt}`, `--filename=${startDir.replace(/\/*$/, '/')}`];
  }
  return ['--getexistingdirectory', startDir, '--title', prompt];
}

async function pickFolderLinux(host: HostPlatform, initialDir?: string): Promise<string | null> {
  const startDir = (await existingDirectory(initialDir)) ?? host.homedir;
  const prompt = resolveHostFolderPickerPrompt(host);
  for (const tool of LINUX_PICKER_TOOLS) {
    try {
      const { stdout } = await host.commands.execFile(tool, linuxPickerArgs(tool, startDir, prompt), {
        maxBuffer: 1024 * 1024,
      });
      return toSelection(stdout);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ENOENT') continue;
      if (isLinuxPickerCancel(err)) return null;
      throw err;
    }
  }
  throw new FolderPickerUnavailableError();
}

function spawnDetached(
  host: HostPlatform,
  command: string,
  args: string[],
  options: { windowsHide?: boolean } = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const child = host.commands.spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      ...options,
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.once('spawn', () => {
      if (!settled) {
        settled = true;
        child.unref();
        resolve();
      }
    });
  });
}

async function openFolder(host: HostPlatform, folderPath: string): Promise<void> {
  const trimmed = folderPath.trim();
  await fs.access(trimmed);
  if (host.platform === 'win32') {
    await spawnDetached(host, 'explorer.exe', [trimmed]);
    return;
  }
  const cmd = host.platform === 'darwin' ? 'open' : 'xdg-open';
  await spawnDetached(host, cmd, [trimmed]);
}

async function openBrowser(host: HostPlatform, url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported browser URL protocol: ${parsed.protocol}`);
  }
  if (host.platform === 'win32') {
    await spawnDetached(host, 'cmd.exe', ['/c', 'start', '', parsed.toString()], {
      windowsHide: true,
    });
    return;
  }
  const cmd = host.platform === 'darwin' ? 'open' : 'xdg-open';
  await spawnDetached(host, cmd, [parsed.toString()]);
}

export function createSystemDesktopShell(host: HostPlatform): DesktopShell {
  const windowsPicker = host.platform === 'win32' ? createWindowsFolderPicker(host, FOLDER_PICKER_PROMPTS) : null;
  let pickInFlight = false;

  return {
    async pickFolder(initialDir) {
      if (pickInFlight) {
        throw new FolderPickerBusyError();
      }
      pickInFlight = true;
      try {
        if (windowsPicker) return await windowsPicker.pick(initialDir);
        if (host.platform === 'darwin') return await pickFolderMacOS(host, initialDir);
        return await pickFolderLinux(host, initialDir);
      } finally {
        pickInFlight = false;
      }
    },
    warmupFolderPicker() {
      windowsPicker?.warmup();
    },
    openFolder: (folderPath) => openFolder(host, folderPath),
    openBrowser: (url) => openBrowser(host, url),
    async dispose() {
      await windowsPicker?.dispose();
    },
  };
}
