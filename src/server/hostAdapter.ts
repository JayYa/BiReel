import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { currentHostPlatform, type HostEnv, type HostPlatform } from './hostPlatform.js';
import { parseYtDlpProgressLine } from './mediaFiles.js';

const MAX_CAPTURED_LOG_CHARS = 256 * 1024;

export interface BinaryVersionResult {
  available: boolean;
  version: string | null;
  resolvedPath: string;
  error?: string;
}

export interface YtDlpInspectOptions {
  url: string;
  ytDlpPath?: string;
  cookieArgs?: string[];
  signal?: AbortSignal;
}

export interface YtDlpCookiesTestOptions {
  ytDlpPath?: string;
  cookieArgs: string[];
  signal?: AbortSignal;
}

export interface YtDlpDownloadProgress {
  percent?: number;
  speedText?: string;
  totalSizeText?: string;
  downloadedText?: string;
  etaText?: string;
  rawLine?: string;
}

export interface YtDlpDownloadOptions {
  args: string[];
  cwd?: string;
  ytDlpPath?: string;
  ffmpegPath?: string;
  cookieArgs?: string[];
  signal?: AbortSignal;
  onProgress?: (progress: YtDlpDownloadProgress) => void;
}

export interface YtDlpDownloadResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface HostAdapter {
  checkYtDlp(customPath?: string): Promise<BinaryVersionResult>;
  checkFfmpeg(customPath?: string): Promise<BinaryVersionResult>;
  pickFolder(initialDir?: string): Promise<string | null>;
  openFolder(folderPath: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
  inspectVideo(options: YtDlpInspectOptions): Promise<string>;
  testCookies(options: YtDlpCookiesTestOptions): Promise<{ ok: boolean; error?: string }>;
  downloadWithYtDlp(options: YtDlpDownloadOptions): Promise<YtDlpDownloadResult>;
}

export function parseFfmpegVersion(output: string): string | null {
  const firstLine = output.split(/\r?\n/).find((line) => line.trim().length > 0);
  if (!firstLine) return null;
  const match = firstLine.match(/ffmpeg\s+version\s+([^\s]+)/i);
  return match?.[1] ?? firstLine.trim();
}

export function parseYtDlpVersion(output: string): string | null {
  const firstLine = output.split(/\r?\n/).find((line) => line.trim().length > 0);
  return firstLine ? firstLine.trim() : null;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

type ManagedBinary = 'ffmpeg' | 'yt-dlp';

/**
 * Well-known install locations to check when a binary is not on PATH (e.g. installed
 * after the terminal that launched BiReel was opened). Ordered by preference.
 */
export function fallbackBinaryCandidates(binaryName: ManagedBinary, host: HostPlatform): string[] {
  if (host.platform === 'win32') {
    const exeName = `${binaryName}.exe`;
    const { LOCALAPPDATA: localAppData, USERPROFILE: userProfile, ProgramData: programData } =
      host.env;
    return [
      ...(localAppData ? [path.join(localAppData, 'Microsoft', 'WinGet', 'Links', exeName)] : []),
      ...(userProfile ? [path.join(userProfile, 'scoop', 'shims', exeName)] : []),
      ...(programData ? [path.join(programData, 'chocolatey', 'bin', exeName)] : []),
    ];
  }
  const dirs =
    host.platform === 'darwin'
      ? [
          ...(host.env.HOMEBREW_PREFIX ? [path.posix.join(host.env.HOMEBREW_PREFIX, 'bin')] : []),
          '/opt/homebrew/bin',
          '/usr/local/bin',
        ]
      : [path.posix.join(host.homedir, '.local', 'bin')];
  return [...new Set(dirs.map((dir) => path.posix.join(dir, binaryName)))];
}

export async function findFallbackBinary(
  binaryName: ManagedBinary,
  host: HostPlatform,
): Promise<string | null> {
  for (const candidate of fallbackBinaryCandidates(binaryName, host)) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return host.platform === 'win32' ? findInWinGetPackages(binaryName, host.env) : null;
}

async function findInWinGetPackages(
  binaryName: ManagedBinary,
  hostEnv: HostEnv,
): Promise<string | null> {
  const env = { localAppData: hostEnv.LOCALAPPDATA };
  const exeName = `${binaryName}.exe`;

  if (env.localAppData) {
    const packagesRoot = path.join(env.localAppData, 'Microsoft', 'WinGet', 'Packages');
    try {
      const entries = await fs.readdir(packagesRoot, { withFileTypes: true });
      const keyword = binaryName.toLowerCase();
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.toLowerCase().includes(keyword)) {
          continue;
        }
        const pkgDir = path.join(packagesRoot, entry.name);
        const shallowCandidates = [
          path.join(pkgDir, exeName),
          path.join(pkgDir, 'bin', exeName),
        ];
        for (const candidate of shallowCandidates) {
          if (await fileExists(candidate)) {
            return candidate;
          }
        }
        try {
          const subEntries = await fs.readdir(pkgDir, { withFileTypes: true });
          for (const sub of subEntries) {
            if (!sub.isDirectory()) continue;
            const nestedCandidates = [
              path.join(pkgDir, sub.name, 'bin', exeName),
              path.join(pkgDir, sub.name, exeName),
            ];
            for (const candidate of nestedCandidates) {
              if (await fileExists(candidate)) {
                return candidate;
              }
            }
          }
        } catch {
          // Ignore unreadable package subdirectories
        }
      }
    } catch {
      // WinGet Packages directory may not exist
    }
  }

  return null;
}

async function resolveExecutablePath(host: HostPlatform, binary: string): Promise<string> {
  const trimmed = binary.trim();
  if (trimmed.includes('\\') || trimmed.includes('/')) {
    return trimmed;
  }
  const lookupCmd = host.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await host.commands.execFile(lookupCmd, [trimmed], {
      timeout: 5000,
      windowsHide: true,
    });
    const firstMatch = stdout.split(/\r?\n/).find((line) => line.trim().length > 0);
    return firstMatch ? firstMatch.trim() : trimmed;
  } catch {
    return trimmed;
  }
}

async function resolveManagedBinary(
  host: HostPlatform,
  binaryName: ManagedBinary,
  customPath?: string,
): Promise<string> {
  const explicit = customPath?.trim();
  if (explicit) {
    return explicit;
  }
  const resolved = await resolveExecutablePath(host, binaryName);
  if (resolved !== binaryName) {
    return resolved;
  }
  return (await findFallbackBinary(binaryName, host)) ?? binaryName;
}

function formatExecError(err: unknown): string {
  if (err && typeof err === 'object') {
    const record = err as { code?: string; message?: string; stderr?: string };
    if (record.code === 'ENOENT') {
      return '未找到可执行文件（ENOENT）';
    }
    if (typeof record.stderr === 'string' && record.stderr.trim()) {
      return record.stderr.trim();
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
  }
  return String(err);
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
  '$dialog.Description = "选择 BiReel 默认下载目录"',
  '$dialog.ShowNewFolderButton = $true',
  'if ($env:BIREEL_INITIAL_DIR -and (Test-Path -LiteralPath $env:BIREEL_INITIAL_DIR)) { $dialog.SelectedPath = $env:BIREEL_INITIAL_DIR }',
  '$result = $dialog.ShowDialog($owner)',
  '$owner.Dispose()',
  'if ($result -eq [System.Windows.Forms.DialogResult]::OK) {',
  '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  '  [Console]::Write($dialog.SelectedPath)',
  '}',
].join('; ');

export const YOUTUBE_COOKIE_TEST_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

function hasExplicitCookieArg(args: string[]): boolean {
  return args.some(
    (arg) =>
      arg === '--cookies' ||
      arg === '--cookies-from-browser' ||
      arg.startsWith('--cookies=') ||
      arg.startsWith('--cookies-from-browser='),
  );
}

export function buildYtDlpInspectArgs(options: Pick<YtDlpInspectOptions, 'url' | 'cookieArgs'>): string[] {
  return [
    '--no-playlist',
    '--dump-single-json',
    '--no-warnings',
    ...(options.cookieArgs ?? []),
    '--',
    options.url,
  ];
}

export function buildYtDlpCookiesTestArgs(
  options: Pick<YtDlpCookiesTestOptions, 'cookieArgs'>,
): string[] {
  return [
    '--no-playlist',
    '--skip-download',
    '--no-warnings',
    '--print',
    'id',
    ...options.cookieArgs,
    '--',
    YOUTUBE_COOKIE_TEST_URL,
  ];
}

export function buildYtDlpDownloadArgs(
  options: Pick<YtDlpDownloadOptions, 'args' | 'ffmpegPath' | 'cookieArgs'>,
): string[] {
  const args = [...options.args];
  if (
    !args.includes('--') &&
    args.length > 0 &&
    /^https?:\/\//i.test(args[args.length - 1]!)
  ) {
    args.splice(args.length - 1, 0, '--');
  }
  if (options.cookieArgs && options.cookieArgs.length > 0 && !hasExplicitCookieArg(args)) {
    args.unshift(...options.cookieArgs);
  }
  if (options.ffmpegPath?.trim()) {
    args.unshift('--ffmpeg-location', options.ffmpegPath.trim());
  }
  return args;
}

function appendBoundedLog(current: string, addition: string): string {
  const combined = current + addition;
  if (combined.length <= MAX_CAPTURED_LOG_CHARS) {
    return combined;
  }
  return combined.slice(combined.length - MAX_CAPTURED_LOG_CHARS);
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

function terminateChildProcessTree(host: HostPlatform, child: ChildProcess): void {
  if (child.exitCode !== null || child.killed) {
    return;
  }
  if (host.platform === 'win32' && typeof child.pid === 'number') {
    try {
      const killer = host.commands.spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // Ignore already exited child
        }
      });
      killer.on('close', (code) => {
        if (code !== 0 && child.exitCode === null) {
          try {
            child.kill();
          } catch {
            // Ignore already exited child
          }
        }
      });
      return;
    } catch {
      // Fall through to direct kill
    }
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore already exited child
  }
}

export interface SystemHostAdapterOptions {
  /** Host platform information; defaults to the current process. */
  hostPlatform?: HostPlatform;
}

export function createSystemHostAdapter(options: SystemHostAdapterOptions = {}): HostAdapter {
  const host = options.hostPlatform ?? currentHostPlatform();
  return {
    async checkYtDlp(customPath?: string): Promise<BinaryVersionResult> {
      const target = await resolveManagedBinary(host, 'yt-dlp', customPath);
      try {
        const { stdout } = await host.commands.execFile(target, ['--version'], {
          timeout: 10_000,
          windowsHide: true,
        });
        const resolvedPath = await resolveExecutablePath(host, target);
        return {
          available: true,
          version: parseYtDlpVersion(stdout),
          resolvedPath,
        };
      } catch (err) {
        return {
          available: false,
          version: null,
          resolvedPath: target,
          error: formatExecError(err),
        };
      }
    },

    async checkFfmpeg(customPath?: string): Promise<BinaryVersionResult> {
      const target = await resolveManagedBinary(host, 'ffmpeg', customPath);
      try {
        const { stdout } = await host.commands.execFile(target, ['-version'], {
          timeout: 10_000,
          windowsHide: true,
        });
        const resolvedPath = await resolveExecutablePath(host, target);
        return {
          available: true,
          version: parseFfmpegVersion(stdout),
          resolvedPath,
        };
      } catch (err) {
        return {
          available: false,
          version: null,
          resolvedPath: target,
          error: formatExecError(err),
        };
      }
    },

    async pickFolder(initialDir?: string): Promise<string | null> {
      if (host.platform !== 'win32') {
        throw new Error('原生文件夹选择器当前仅支持 Windows 系统，请手动输入路径');
      }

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
    },

    async openFolder(folderPath: string): Promise<void> {
      const trimmed = folderPath.trim();
      await fs.access(trimmed);
      if (host.platform === 'win32') {
        await spawnDetached(host, 'explorer.exe', [trimmed]);
        return;
      }
      const cmd = host.platform === 'darwin' ? 'open' : 'xdg-open';
      await spawnDetached(host, cmd, [trimmed]);
    },

    async openBrowser(url: string): Promise<void> {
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
    },

    async inspectVideo(options: YtDlpInspectOptions): Promise<string> {
      const target = await resolveManagedBinary(host, 'yt-dlp', options.ytDlpPath);
      const args = buildYtDlpInspectArgs({
        url: options.url,
        cookieArgs: options.cookieArgs ?? [],
      });
      const { stdout } = await host.commands.execFile(target, args, {
        signal: options.signal,
        timeout: 60_000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      });
      return stdout;
    },

    async testCookies(options: YtDlpCookiesTestOptions): Promise<{ ok: boolean; error?: string }> {
      const target = await resolveManagedBinary(host, 'yt-dlp', options.ytDlpPath);
      const args = buildYtDlpCookiesTestArgs({ cookieArgs: options.cookieArgs });
      try {
        await host.commands.execFile(target, args, {
          signal: options.signal,
          timeout: 30_000,
          windowsHide: true,
        });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: formatExecError(err) };
      }
    },

    async downloadWithYtDlp(options: YtDlpDownloadOptions): Promise<YtDlpDownloadResult> {
      if (options.signal?.aborted) {
        return { exitCode: 1, stdout: '', stderr: 'Aborted' };
      }

      const target = await resolveManagedBinary(host, 'yt-dlp', options.ytDlpPath);
      let resolvedFfmpegPath = options.ffmpegPath?.trim() || undefined;
      if (!resolvedFfmpegPath && path.basename(target).toLowerCase().includes('yt-dlp')) {
        const fromPath = await resolveExecutablePath(host, 'ffmpeg');
        if (fromPath === 'ffmpeg') {
          resolvedFfmpegPath = (await findFallbackBinary('ffmpeg', host)) ?? undefined;
        }
      }

      const args = buildYtDlpDownloadArgs({
        args: options.args,
        ffmpegPath: resolvedFfmpegPath,
        cookieArgs: options.cookieArgs ?? [],
      });

      return new Promise<YtDlpDownloadResult>((resolve, reject) => {
        const child = host.commands.spawn(target, args, {
          cwd: options.cwd,
          windowsHide: true,
        });

        let stdout = '';
        let stderr = '';
        const stdoutDecoder = new StringDecoder('utf8');
        const stderrDecoder = new StringDecoder('utf8');
        let stdoutRemainder = '';
        let stderrRemainder = '';

        const emitProgressLine = (line: string) => {
          if (!options.onProgress || !line.trim()) {
            return;
          }
          const parsed = parseYtDlpProgressLine(line);
          options.onProgress(parsed ?? { rawLine: line });
        };

        const onAbort = () => {
          terminateChildProcessTree(host, child);
        };
        if (options.signal) {
          if (options.signal.aborted) {
            onAbort();
          } else {
            options.signal.addEventListener('abort', onAbort, { once: true });
          }
        }

        const handleChunk = (chunk: Buffer, isStderr: boolean) => {
          const text = isStderr ? stderrDecoder.write(chunk) : stdoutDecoder.write(chunk);
          if (isStderr) {
            stderr = appendBoundedLog(stderr, text);
          } else {
            stdout = appendBoundedLog(stdout, text);
          }
          if (options.onProgress) {
            const combined = (isStderr ? stderrRemainder : stdoutRemainder) + text;
            const lines = combined.split(/\r\n|\n|\r/);
            const trailing = lines.pop() ?? '';
            if (isStderr) {
              stderrRemainder = trailing;
            } else {
              stdoutRemainder = trailing;
            }
            for (const line of lines) {
              emitProgressLine(line);
            }
          }
        };

        child.stdout?.on('data', (chunk: Buffer) => handleChunk(chunk, false));
        child.stderr?.on('data', (chunk: Buffer) => handleChunk(chunk, true));

        child.on('error', (err) => {
          options.signal?.removeEventListener('abort', onAbort);
          reject(err);
        });

        child.on('close', (code) => {
          options.signal?.removeEventListener('abort', onAbort);
          const flushedStdout = stdoutDecoder.end();
          const flushedStderr = stderrDecoder.end();
          if (flushedStdout) {
            stdout = appendBoundedLog(stdout, flushedStdout);
          }
          if (flushedStderr) {
            stderr = appendBoundedLog(stderr, flushedStderr);
          }
          emitProgressLine(stdoutRemainder + flushedStdout);
          emitProgressLine(stderrRemainder + flushedStderr);
          resolve({
            exitCode: code ?? 1,
            stdout,
            stderr,
          });
        });
      });
    },
  };
}
