import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FolderPickerAvailability, ManagedBinaryName } from '../shared/types.js';
import { describeFsError, isErrnoCode } from './errno.js';
import { checkFolderPicker, pickFolder } from './folderPicker.js';
import { currentHostPlatform, type HostEnv, type HostPlatform } from './hostPlatform.js';
import { isRecord } from '../shared/guards.js';

export interface BinaryVersionResult {
  available: boolean;
  version: string | null;
  resolvedPath: string;
  error?: string;
}

export interface HostAdapter {
  checkYtDlp(customPath?: string): Promise<BinaryVersionResult>;
  checkFfmpeg(customPath?: string): Promise<BinaryVersionResult>;
  fetchLatestYtDlpRelease(): Promise<string | null>;
  pickFolder(initialDir?: string): Promise<string | null>;
  checkFolderPicker(): Promise<FolderPickerAvailability>;
  openFolder(folderPath: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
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

export function fallbackBinaryCandidates(binaryName: ManagedBinaryName, host: HostPlatform): string[] {
  if (host.platform === 'win32') {
    const exeName = `${binaryName}.exe`;
    const { LOCALAPPDATA: localAppData, USERPROFILE: userProfile, ProgramData: programData } = host.env;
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

export async function findFallbackBinary(binaryName: ManagedBinaryName, host: HostPlatform): Promise<string | null> {
  for (const candidate of fallbackBinaryCandidates(binaryName, host)) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return host.platform === 'win32' ? findInWinGetPackages(binaryName, host.env) : null;
}

async function findInWinGetPackages(binaryName: ManagedBinaryName, hostEnv: HostEnv): Promise<string | null> {
  const localAppData = hostEnv.LOCALAPPDATA;
  if (!localAppData) {
    return null;
  }
  const exeName = `${binaryName}.exe`;
  const packagesRoot = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  let entries: Dirent[];
  try {
    entries = await fs.readdir(packagesRoot, { withFileTypes: true });
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT', 'ENOTDIR')) {
      console.warn(`[BiReel] 无法读取 WinGet 安装目录：${packagesRoot}（${describeFsError(err)}）`);
    }
    return null;
  }

  const keyword = binaryName.toLowerCase();
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.toLowerCase().includes(keyword)) {
      continue;
    }
    const pkgDir = path.join(packagesRoot, entry.name);
    const shallowCandidates = [path.join(pkgDir, exeName), path.join(pkgDir, 'bin', exeName)];
    for (const candidate of shallowCandidates) {
      if (await fileExists(candidate)) {
        return candidate;
      }
    }
    let subEntries: Dirent[];
    try {
      subEntries = await fs.readdir(pkgDir, { withFileTypes: true });
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM')) {
        console.warn(`[BiReel] 无法读取 WinGet 包目录：${pkgDir}（${describeFsError(err)}）`);
      }
      continue;
    }
    for (const sub of subEntries) {
      if (!sub.isDirectory()) continue;
      const nestedCandidates = [path.join(pkgDir, sub.name, 'bin', exeName), path.join(pkgDir, sub.name, exeName)];
      for (const candidate of nestedCandidates) {
        if (await fileExists(candidate)) {
          return candidate;
        }
      }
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

export async function resolveManagedBinary(
  host: HostPlatform,
  binaryName: ManagedBinaryName,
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

export async function resolveFfmpegLocation(host: HostPlatform, customPath: string): Promise<string | undefined> {
  const explicit = customPath.trim();
  if (explicit) {
    return explicit;
  }
  if ((await resolveExecutablePath(host, 'ffmpeg')) !== 'ffmpeg') {
    return undefined;
  }
  return (await findFallbackBinary('ffmpeg', host)) ?? undefined;
}

async function probeManagedBinary(
  host: HostPlatform,
  binaryName: ManagedBinaryName,
  customPath: string | undefined,
  versionArgs: string[],
  parseVersion: (stdout: string) => string | null,
): Promise<BinaryVersionResult> {
  let target = customPath?.trim() || binaryName;
  try {
    target = await resolveManagedBinary(host, binaryName, customPath);
    const { stdout } = await host.commands.execFile(target, versionArgs, {
      timeout: 10_000,
      windowsHide: true,
    });
    return {
      available: true,
      version: parseVersion(stdout),
      resolvedPath: await resolveExecutablePath(host, target),
    };
  } catch (err) {
    return {
      available: false,
      version: null,
      resolvedPath: target,
      error: formatExecError(err),
    };
  }
}

const YT_DLP_LATEST_RELEASE_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const YT_DLP_LATEST_RELEASE_TIMEOUT_MS = 3000;

export interface YtDlpLatestReleaseSource {
  url?: string;
  timeoutMs?: number;
}

async function fetchLatestYtDlpRelease(source: YtDlpLatestReleaseSource): Promise<string | null> {
  try {
    const response = await fetch(source.url ?? YT_DLP_LATEST_RELEASE_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BiReel' },
      signal: AbortSignal.timeout(source.timeoutMs ?? YT_DLP_LATEST_RELEASE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isRecord(body) && typeof body.tag_name === 'string' && body.tag_name.trim() ? body.tag_name.trim() : null;
  } catch {
    return null;
  }
}

function formatExecError(err: unknown): string {
  if (isRecord(err)) {
    if (err.code === 'ENOENT') {
      return '未找到可执行文件（ENOENT）';
    }
    if (typeof err.stderr === 'string' && err.stderr.trim()) {
      return err.stderr.trim();
    }
    if (typeof err.message === 'string' && err.message.trim()) {
      return err.message.trim();
    }
  }
  return String(err);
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

export interface SystemHostAdapterOptions {
  hostPlatform?: HostPlatform;
  ytDlpLatestRelease?: YtDlpLatestReleaseSource;
}

export function createSystemHostAdapter(options: SystemHostAdapterOptions = {}): HostAdapter {
  const host = options.hostPlatform ?? currentHostPlatform();
  return {
    checkYtDlp(customPath?: string): Promise<BinaryVersionResult> {
      return probeManagedBinary(host, 'yt-dlp', customPath, ['--version'], parseYtDlpVersion);
    },

    checkFfmpeg(customPath?: string): Promise<BinaryVersionResult> {
      return probeManagedBinary(host, 'ffmpeg', customPath, ['-version'], parseFfmpegVersion);
    },

    fetchLatestYtDlpRelease(): Promise<string | null> {
      return fetchLatestYtDlpRelease(options.ytDlpLatestRelease ?? {});
    },

    pickFolder(initialDir?: string): Promise<string | null> {
      return pickFolder(host, initialDir);
    },

    checkFolderPicker(): Promise<FolderPickerAvailability> {
      return checkFolderPicker(host);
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
  };
}
