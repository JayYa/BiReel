import fs from 'node:fs/promises';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { isRecord } from '../shared/guards.js';
import { CodedError } from './codedError.js';

export interface DesktopShell {
  pickFolder(initialDir?: string): Promise<string | null>;
  openFolder(folderPath: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
}

export const FOLDER_PICKER_UNAVAILABLE = 'FOLDER_PICKER_UNAVAILABLE';

const FOLDER_PICKER_UNAVAILABLE_MESSAGE = '未检测到系统文件夹选择器（Linux 需安装 zenity 或 kdialog），请手动输入路径';

const PICKER_PROMPT = '选择 BiReel 默认下载目录';

export class FolderPickerUnavailableError extends CodedError<typeof FOLDER_PICKER_UNAVAILABLE> {
  constructor(message = FOLDER_PICKER_UNAVAILABLE_MESSAGE) {
    super(FOLDER_PICKER_UNAVAILABLE, message);
  }
}

const WINDOWS_DPI_AWARENESS =
  '$DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = [IntPtr]-4; ' +
  'try { Add-Type -Namespace BiReel -Name Dpi -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();\'; ' +
  '$dpiAware = [BiReel.Dpi]::SetProcessDpiAwarenessContext($DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) } catch { $dpiAware = $false }; ' +
  'if (-not $dpiAware) { try { [void][BiReel.Dpi]::SetProcessDPIAware() } catch {} }';

const WINDOWS_FOLDER_PICKER_SCRIPT = [
  WINDOWS_DPI_AWARENESS,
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
  return toSelection(stdout);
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
    if (isOsascriptCancel(err)) return null;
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
      if (code === 'ENOENT') continue;
      if (isLinuxPickerCancel(err)) return null;
      throw err;
    }
  }
  throw new FolderPickerUnavailableError();
}

function pickFolder(host: HostPlatform, initialDir?: string): Promise<string | null> {
  if (host.platform === 'win32') return pickFolderWindows(host, initialDir);
  if (host.platform === 'darwin') return pickFolderMacOS(host, initialDir);
  return pickFolderLinux(host, initialDir);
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

export function createSystemDesktopShell(host: HostPlatform = currentHostPlatform()): DesktopShell {
  return {
    pickFolder: (initialDir) => pickFolder(host, initialDir),
    openFolder: (folderPath) => openFolder(host, folderPath),
    openBrowser: (url) => openBrowser(host, url),
  };
}
