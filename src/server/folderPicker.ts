import fs from 'node:fs/promises';
import type { FolderPickerHealth } from '../shared/types.js';
import type { HostPlatform } from './hostPlatform.js';

export const FOLDER_PICKER_UNAVAILABLE = 'FOLDER_PICKER_UNAVAILABLE';

const PICKER_PROMPT = '选择 BiReel 默认下载目录';
const UNAVAILABLE_MESSAGE =
  '未找到可用的文件夹选择器（需要 zenity 或 kdialog），请手动输入路径';

export type FolderPickerAvailability = FolderPickerHealth;

/** Thrown when no native folder picker exists on this host; the user must type the path. */
export class FolderPickerUnavailableError extends Error {
  readonly code = FOLDER_PICKER_UNAVAILABLE;

  constructor(message = UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'FolderPickerUnavailableError';
  }
}

const WINDOWS_FOLDER_PICKER_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '[System.Windows.Forms.Application]::EnableVisualStyles()',
  '$owner = New-Object System.Windows.Forms.Form',
  '$owner.TopMost = $true',
  '$owner.ShowInTaskbar = $false',
  '$owner.StartPosition = "Manual"',
  '$owner.Location = New-Object System.Drawing.Point(-32000, -32000)',
  '$owner.Size = New-Object System.Drawing.Size(1, 1)',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
  `$dialog.Description = "${PICKER_PROMPT}"`,
  '$dialog.ShowNewFolderButton = $true',
  'if ($env:BIREEL_INITIAL_DIR -and (Test-Path -LiteralPath $env:BIREEL_INITIAL_DIR)) { $dialog.SelectedPath = $env:BIREEL_INITIAL_DIR }',
  '$result = $dialog.ShowDialog($owner)',
  '$owner.Dispose()',
  'if ($result -eq [System.Windows.Forms.DialogResult]::OK) {',
  '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '  [Console]::Write($dialog.SelectedPath)',
  '}',
].join('; ');

/** The initial directory is passed as argv so it never needs AppleScript string escaping. */
const MACOS_FOLDER_PICKER_SCRIPT = [
  'on run argv',
  `set promptText to "${PICKER_PROMPT}"`,
  'if (count of argv) > 0 then',
  'return POSIX path of (choose folder with prompt promptText default location (POSIX file (item 1 of argv)))',
  'else',
  'return POSIX path of (choose folder with prompt promptText)',
  'end if',
  'end run',
];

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
  return err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
}

function stripTrailingSeparator(selected: string): string {
  return selected.length > 1 ? selected.replace(/\/+$/, '') : selected;
}

function toSelection(stdout: string): string | null {
  const selected = stdout.trim();
  return selected.length > 0 ? stripTrailingSeparator(selected) : null;
}

async function commandExists(host: HostPlatform, command: string): Promise<boolean> {
  try {
    await host.commands.execFile('which', [command], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** Reports whether a native folder picker can be shown on this host, without opening one. */
export async function checkFolderPicker(host: HostPlatform): Promise<FolderPickerAvailability> {
  if (host.platform === 'win32') return { available: true, tool: 'powershell' };
  if (host.platform === 'darwin') return { available: true, tool: 'osascript' };
  for (const tool of LINUX_PICKER_TOOLS) {
    if (await commandExists(host, tool)) {
      return { available: true, tool };
    }
  }
  return { available: false, tool: null };
}

async function pickFolderWindows(host: HostPlatform, initialDir?: string): Promise<string | null> {
  const env: Record<string, string | undefined> = { ...host.env };
  if (initialDir?.trim()) {
    env.BIREEL_INITIAL_DIR = initialDir.trim();
  } else {
    delete env.BIREEL_INITIAL_DIR;
  }

  const { stdout } = await host.commands.execFile(
    'powershell.exe',
    ['-NoProfile', '-STA', '-Command', WINDOWS_FOLDER_PICKER_SCRIPT],
    {
      env,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    },
  );
  const selected = stdout.trim();
  return selected.length > 0 ? selected : null;
}

async function pickFolderMacOS(host: HostPlatform, initialDir?: string): Promise<string | null> {
  const startDir = await existingDirectory(initialDir);
  const args = MACOS_FOLDER_PICKER_SCRIPT.flatMap((line) => ['-e', line]);
  if (startDir) args.push(startDir);
  try {
    const { stdout } = await host.commands.execFile('osascript', args, {
      maxBuffer: 1024 * 1024,
    });
    return toSelection(stdout);
  } catch (err) {
    if (errorCode(err) === 1) return null; // User canceled (-128)
    throw err;
  }
}

function linuxPickerArgs(tool: (typeof LINUX_PICKER_TOOLS)[number], startDir: string): string[] {
  if (tool === 'zenity') {
    return [
      '--file-selection',
      '--directory',
      `--title=${PICKER_PROMPT}`,
      `--filename=${startDir.replace(/\/*$/, '/')}`,
    ];
  }
  return ['--getexistingdirectory', startDir, '--title', PICKER_PROMPT];
}

async function pickFolderLinux(host: HostPlatform, initialDir?: string): Promise<string | null> {
  const startDir = (await existingDirectory(initialDir)) ?? host.homedir;
  for (const tool of LINUX_PICKER_TOOLS) {
    try {
      const { stdout } = await host.commands.execFile(tool, linuxPickerArgs(tool, startDir), {
        maxBuffer: 1024 * 1024,
      });
      return toSelection(stdout);
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ENOENT') continue; // Tool not installed, try the next one
      if (code === 1) return null; // User canceled
      throw err;
    }
  }
  throw new FolderPickerUnavailableError();
}

/** Shows the native folder picker; resolves to null when the user cancels. */
export function pickFolder(host: HostPlatform, initialDir?: string): Promise<string | null> {
  if (host.platform === 'win32') return pickFolderWindows(host, initialDir);
  if (host.platform === 'darwin') return pickFolderMacOS(host, initialDir);
  return pickFolderLinux(host, initialDir);
}
