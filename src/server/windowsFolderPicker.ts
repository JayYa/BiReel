import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isRecord } from '../shared/guards.js';
import type { ClockTimer } from './clock.js';
import type { FolderPickerPrompts } from './folderPickerLocale.js';
import type { HostPlatform } from './hostPlatform.js';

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

function escapePowerShellSingleQuoted(value: string): string {
  return value.replaceAll("'", "''");
}

function resolveDefaultFolderPickerIconPath(): string | undefined {
  const candidates = [
    path.resolve(import.meta.dirname, '../../dist/client/favicon.ico'),
    path.resolve(import.meta.dirname, '../../public/favicon.ico'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function buildWindowsWorkerScript(prompts: FolderPickerPrompts, iconPath?: string): string {
  const escapedZhHans = escapePowerShellSingleQuoted(prompts.zhHans);
  const escapedZhHant = escapePowerShellSingleQuoted(prompts.zhHant);
  const escapedEn = escapePowerShellSingleQuoted(prompts.en);
  const escapedIconPath = escapePowerShellSingleQuoted(iconPath ?? '');
  return [
    'Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"',
    'using System;',
    'using System.Drawing;',
    'using System.IO;',
    'using System.Runtime.InteropServices;',
    'using System.Windows.Forms;',
    'namespace BiReel {',
    '  public static class FolderPicker {',
    '    private const int ERROR_CANCELLED = unchecked((int)0x800704C7);',
    '    private const uint FOS_PICKFOLDERS = 0x00000020;',
    '    private const uint FOS_FORCEFILESYSTEM = 0x00000040;',
    '    private const uint FOS_PATHMUSTEXIST = 0x00000800;',
    '    private const uint SIGDN_FILESYSPATH = 0x80058000;',
    '    [DllImport("user32.dll")]',
    '    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);',
    '    [DllImport("user32.dll")]',
    '    private static extern bool SetProcessDPIAware();',
    '    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]',
    '    private static extern int SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItem ppv);',
    '    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]',
    '    private class FileOpenDialogRCW {}',
    '    [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '    private interface IFileOpenDialog {',
    '      [PreserveSig] int Show(IntPtr hwndOwner);',
    '      void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);',
    '      void SetFileTypeIndex(uint iFileType);',
    '      void GetFileTypeIndex(out uint piFileType);',
    '      void Advise(IntPtr pfde, out uint pdwCookie);',
    '      void Unadvise(uint dwCookie);',
    '      void SetOptions(uint fos);',
    '      void GetOptions(out uint pfos);',
    '      void SetDefaultFolder(IShellItem psi);',
    '      void SetFolder(IShellItem psi);',
    '      void GetFolder(out IShellItem ppsi);',
    '      void GetCurrentSelection(out IShellItem ppsi);',
    '      void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);',
    '      void GetFileName(out IntPtr pszName);',
    '      void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);',
    '      void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);',
    '      void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);',
    '      void GetResult(out IShellItem ppsi);',
    '    }',
    '    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '    private interface IShellItem {',
    '      void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);',
    '      void GetParent(out IShellItem ppsi);',
    '      void GetDisplayName(uint sigdnName, out IntPtr ppszName);',
    '      void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);',
    '      void Compare(IShellItem psi, uint hint, out int piOrder);',
    '    }',
    '    public static void Init() {',
    '      bool dpiAware = false;',
    '      try { dpiAware = SetProcessDpiAwarenessContext((IntPtr)(-4)); } catch { dpiAware = false; }',
    '      if (!dpiAware) { try { SetProcessDPIAware(); } catch {} }',
    '      Application.EnableVisualStyles();',
    '    }',
    '    public static string ResolvePrompt(string uiCultureName, string zhHans, string zhHant, string fallbackEn) {',
    '      if (string.IsNullOrWhiteSpace(uiCultureName)) return fallbackEn;',
    "      string normalized = uiCultureName.Trim().ToLowerInvariant().Replace('_', '-');",
    "      string[] parts = normalized.Split('-');",
    '      if (parts.Length == 0 || parts[0] != "zh") return fallbackEn;',
    '      for (int i = 1; i < parts.Length; i++) {',
    '        if (parts[i] == "hans") return zhHans;',
    '      }',
    '      for (int i = 1; i < parts.Length; i++) {',
    '        if (parts[i] == "hant" || parts[i] == "tw" || parts[i] == "hk" || parts[i] == "mo") return zhHant;',
    '      }',
    '      return zhHans;',
    '    }',
    '    private static string PickModern(IntPtr ownerHandle, string title, string initialDir) {',
    '      IFileOpenDialog dialog = (IFileOpenDialog)(new FileOpenDialogRCW());',
    '      IShellItem initialItem = null;',
    '      IShellItem resultItem = null;',
    '      try {',
    '        uint options;',
    '        dialog.GetOptions(out options);',
    '        dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);',
    '        if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);',
    '        if (!string.IsNullOrEmpty(initialDir) && Directory.Exists(initialDir)) {',
    '          Guid iidShellItem = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");',
    '          if (SHCreateItemFromParsingName(initialDir, IntPtr.Zero, ref iidShellItem, out initialItem) == 0 && initialItem != null) {',
    '            dialog.SetFolder(initialItem);',
    '          }',
    '        }',
    '        int hr = dialog.Show(ownerHandle);',
    '        if (hr == ERROR_CANCELLED) return null;',
    '        if (hr != 0) Marshal.ThrowExceptionForHR(hr);',
    '        dialog.GetResult(out resultItem);',
    '        IntPtr pszPath;',
    '        resultItem.GetDisplayName(SIGDN_FILESYSPATH, out pszPath);',
    '        try {',
    '          return Marshal.PtrToStringUni(pszPath);',
    '        } finally {',
    '          Marshal.FreeCoTaskMem(pszPath);',
    '        }',
    '      } finally {',
    '        if (resultItem != null) Marshal.ReleaseComObject(resultItem);',
    '        if (initialItem != null) Marshal.ReleaseComObject(initialItem);',
    '        Marshal.ReleaseComObject(dialog);',
    '      }',
    '    }',
    '    private static string PickLegacy(Form owner, string title, string initialDir) {',
    '      using (FolderBrowserDialog dialog = new FolderBrowserDialog()) {',
    '        dialog.Description = title;',
    '        dialog.ShowNewFolderButton = true;',
    '        if (!string.IsNullOrEmpty(initialDir) && Directory.Exists(initialDir)) {',
    '          dialog.SelectedPath = initialDir;',
    '        }',
    '        return dialog.ShowDialog(owner) == DialogResult.OK ? dialog.SelectedPath : null;',
    '      }',
    '    }',
    '    public static string Pick(string title, string initialDir, string iconPath) {',
    '      Icon ownerIcon = null;',
    '      try {',
    '        using (Form owner = new Form()) {',
    '          owner.TopMost = true;',
    '          owner.ShowInTaskbar = false;',
    '          owner.StartPosition = FormStartPosition.Manual;',
    '          owner.Location = new System.Drawing.Point(-32000, -32000);',
    '          owner.Size = new System.Drawing.Size(1, 1);',
    '          owner.Opacity = 0;',
    '          if (!string.IsNullOrEmpty(iconPath) && File.Exists(iconPath)) {',
    '            try {',
    '              ownerIcon = new Icon(iconPath);',
    '              owner.Icon = ownerIcon;',
    '            } catch {',
    '              ownerIcon = null;',
    '            }',
    '          }',
    '          owner.Show();',
    '          try {',
    '            try {',
    '              return PickModern(owner.Handle, title, initialDir);',
    '            } catch {',
    '              return PickLegacy(owner, title, initialDir);',
    '            }',
    '          } finally {',
    '            owner.Close();',
    '          }',
    '        }',
    '      } finally {',
    '        if (ownerIcon != null) ownerIcon.Dispose();',
    '      }',
    '    }',
    '  }',
    '}',
    '"@',
    '[BiReel.FolderPicker]::Init()',
    `$prompt = [BiReel.FolderPicker]::ResolvePrompt([System.Globalization.CultureInfo]::CurrentUICulture.Name, '${escapedZhHans}', '${escapedZhHant}', '${escapedEn}')`,
    `$iconPath = '${escapedIconPath}'`,
    '$utf8 = [System.Text.UTF8Encoding]::new($false)',
    '$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)',
    '$writer = [System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)',
    '$writer.AutoFlush = $true',
    '$null = ("{}" | ConvertFrom-Json); $null = (@{ id = 0; cancelled = $true; path = $null } | ConvertTo-Json -Compress)',
    'while ($null -ne ($line = $reader.ReadLine())) {',
    '  if ([string]::IsNullOrWhiteSpace($line)) { continue }',
    '  $req = $line | ConvertFrom-Json',
    '  try {',
    '    $initialDir = if ($null -ne $req.initialDir) { [string]$req.initialDir } else { "" }',
    '    $selected = [BiReel.FolderPicker]::Pick($prompt, $initialDir, $iconPath)',
    '    $hasPath = -not [string]::IsNullOrWhiteSpace($selected)',
    '    $res = @{ id = $req.id; cancelled = (-not $hasPath); path = $(if ($hasPath) { $selected } else { $null }) }',
    '  } catch {',
    '    $res = @{ id = $req.id; error = $_.Exception.Message }',
    '  }',
    '  $writer.WriteLine(($res | ConvertTo-Json -Compress))',
    '}',
  ].join('\n');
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

export function createWindowsFolderPicker(host: HostPlatform, prompts: FolderPickerPrompts): WindowsFolderPicker {
  const script = buildWindowsWorkerScript(prompts, resolveDefaultFolderPickerIconPath());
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
