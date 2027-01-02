import fs from 'node:fs/promises';
import path from 'node:path';
import type { HostPlatformName, ManagedBinaryName, ToolInstallSource } from '../../shared/types.js';
import type { HostEnv } from '../hostPlatform.js';

export interface ToolUpgradeExec {
  command: string;
  args: readonly string[];
}

export interface ToolInstallPlan {
  installSource: ToolInstallSource;
  canAutoUpdate: boolean;
  upgradeCommand: string | null;
  upgradeInstruction: string;
  upgradeNote: string;
  exec: ToolUpgradeExec | null;
}

const SAFE_PACKAGE_ID = /^[a-zA-Z0-9._@+-]+$/;
const CONDA_PATH_RE = /\/(?:mini|ana)?conda\d*\/|\/(?:mamba|mini)forge\d*\//i;

async function isCondaEnv(envRoot: string): Promise<boolean> {
  try {
    return (await fs.stat(path.join(envRoot, 'conda-meta'))).isDirectory();
  } catch {
    return false;
  }
}

async function safeRealpath(filePath: string): Promise<string> {
  try {
    return await fs.realpath(filePath);
  } catch {
    return filePath;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function normalizeWin(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

function extractWinGetPackageId(originalPath: string): string | null {
  const match = /\/microsoft\/winget\/packages\/([^/]+)\//i.exec(normalizePosix(originalPath));
  if (!match?.[1]) return null;
  const folder = match[1];
  const wingetSourceIdx = folder.indexOf('_Microsoft.Winget.Source_');
  const candidate = wingetSourceIdx > 0 ? folder.slice(0, wingetSourceIdx) : (folder.split('_')[0] ?? '');
  if (!candidate.includes('.') || !SAFE_PACKAGE_ID.test(candidate)) return null;
  return candidate;
}

function extractScoopApp(originalPath: string): string | null {
  const match = /\/scoop\/apps\/([^/]+)\//i.exec(normalizePosix(originalPath));
  const candidate = match?.[1];
  return candidate && SAFE_PACKAGE_ID.test(candidate) ? candidate : null;
}

async function readScoopShimApp(shimExePath: string): Promise<string | null> {
  const shimFile = shimExePath.replace(/\.exe$/i, '.shim');
  try {
    const content = await fs.readFile(shimFile, 'utf8');
    const line = content.split(/\r?\n/).find((l) => /^\s*path\s*=/i.test(l));
    if (!line) return null;
    const rawTarget = line
      .replace(/^\s*path\s*=\s*/i, '')
      .trim()
      .replace(/^"|"$/g, '');
    return extractScoopApp(rawTarget);
  } catch {
    return null;
  }
}

function extractHomebrewFormula(originalPath: string): string | null {
  const normalized = normalizePosix(originalPath);
  const cellar = /\/Cellar\/([^/]+)\//.exec(normalized);
  const opt = /\/(?:homebrew|\.linuxbrew|usr\/local)\/opt\/([^/]+)\//.exec(normalized);
  const candidate = cellar?.[1] ?? opt?.[1];
  return candidate && SAFE_PACKAGE_ID.test(candidate) ? candidate : null;
}

function autoUpdatablePlan(
  installSource: ToolInstallSource,
  upgradeCommand: string,
  exec: ToolUpgradeExec,
  upgradeNote = '',
): ToolInstallPlan {
  return {
    installSource,
    canAutoUpdate: true,
    upgradeCommand,
    upgradeInstruction: `在终端运行 ${upgradeCommand} 升级`,
    upgradeNote,
    exec,
  };
}

function manualCommandPlan(
  installSource: ToolInstallSource,
  upgradeCommand: string,
  upgradeNote: string,
): ToolInstallPlan {
  return {
    installSource,
    canAutoUpdate: false,
    upgradeCommand,
    upgradeInstruction: `在终端运行 ${upgradeCommand} 升级`,
    upgradeNote,
    exec: null,
  };
}

function unknownPlan(binary: ManagedBinaryName): ToolInstallPlan {
  if (binary === 'yt-dlp') {
    return {
      installSource: { kind: 'unknown', label: '未知' },
      canAutoUpdate: false,
      upgradeCommand: 'yt-dlp -U',
      upgradeInstruction: '使用原安装方式升级',
      upgradeNote: '未识别安装方式，请使用原安装方式更新；如为官方独立可执行版，可尝试运行 yt-dlp -U。',
      exec: null,
    };
  }
  return {
    installSource: { kind: 'unknown', label: '未知' },
    canAutoUpdate: false,
    upgradeCommand: null,
    upgradeInstruction: '使用原安装方式升级',
    upgradeNote: '未识别安装方式，请使用原安装方式更新。',
    exec: null,
  };
}

function detectPipxOrUv(binary: ManagedBinaryName, lowerPaths: readonly string[]): ToolInstallPlan | null {
  if (binary !== 'yt-dlp') return null;
  if (lowerPaths.some((p) => p.includes('/pipx/venvs/yt-dlp/'))) {
    return autoUpdatablePlan({ kind: 'pipx', label: 'pipx' }, 'pipx upgrade yt-dlp', {
      command: 'pipx',
      args: ['upgrade', 'yt-dlp'],
    });
  }
  if (lowerPaths.some((p) => p.includes('/uv/tools/yt-dlp/'))) {
    return autoUpdatablePlan({ kind: 'uv', label: 'uv' }, 'uv tool upgrade yt-dlp', {
      command: 'uv',
      args: ['tool', 'upgrade', 'yt-dlp'],
    });
  }
  return null;
}

async function detectWindowsPlan(
  binary: ManagedBinaryName,
  resolvedPath: string,
  realPath: string,
): Promise<ToolInstallPlan> {
  const candidates = [realPath, resolvedPath];
  const lowerPaths = candidates.map(normalizeWin);

  if (lowerPaths.some((p) => p.includes('/microsoft/winget/'))) {
    const packageId = extractWinGetPackageId(realPath) ?? extractWinGetPackageId(resolvedPath);
    if (packageId) {
      return autoUpdatablePlan({ kind: 'winget', label: 'WinGet' }, `winget upgrade --id ${packageId} --exact`, {
        command: 'winget',
        args: [
          'upgrade',
          '--id',
          packageId,
          '--exact',
          '--disable-interactivity',
          '--accept-source-agreements',
          '--accept-package-agreements',
        ],
      });
    }
    return {
      installSource: { kind: 'winget', label: 'WinGet' },
      canAutoUpdate: false,
      upgradeCommand: null,
      upgradeInstruction: '使用 WinGet 升级对应软件包',
      upgradeNote: `检测到 WinGet 安装，但未能确定软件包 ID，请在终端运行 winget list ${binary} 确认后升级。`,
      exec: null,
    };
  }

  if (lowerPaths.some((p) => p.includes('/scoop/apps/') || p.includes('/scoop/shims/'))) {
    const app =
      extractScoopApp(realPath) ?? extractScoopApp(resolvedPath) ?? (await readScoopShimApp(resolvedPath)) ?? binary;
    return autoUpdatablePlan({ kind: 'scoop', label: 'Scoop' }, `scoop update ${app}`, {
      command: 'cmd.exe',
      args: ['/d', '/c', 'scoop', 'update', app],
    });
  }

  if (lowerPaths.some((p) => p.includes('/chocolatey/'))) {
    return manualCommandPlan(
      { kind: 'chocolatey', label: 'Chocolatey' },
      `choco upgrade ${binary}`,
      'Chocolatey 升级通常需要管理员权限，请在管理员终端中运行。',
    );
  }

  const pipxOrUv = detectPipxOrUv(binary, lowerPaths);
  if (pipxOrUv) return pipxOrUv;

  if (binary === 'yt-dlp') {
    for (const candidate of candidates) {
      const lower = normalizeWin(candidate);
      if (!lower.endsWith('/scripts/yt-dlp.exe') || CONDA_PATH_RE.test(lower)) continue;
      const scriptsDir = path.win32.dirname(candidate);
      const envRoot = path.win32.dirname(scriptsDir);
      if (await isCondaEnv(envRoot)) continue;
      const siblingPython = path.win32.join(scriptsDir, 'python.exe');
      const parentPython = path.win32.join(envRoot, 'python.exe');
      let pythonExe: string | null = null;
      if (await fileExists(siblingPython)) {
        pythonExe = siblingPython;
      } else if (await fileExists(parentPython)) {
        pythonExe = parentPython;
      } else if (/\/\.?venv\//i.test(lower)) {
        pythonExe = siblingPython;
      } else if (/\/python\d+\/scripts\//i.test(lower)) {
        pythonExe = parentPython;
      }
      if (pythonExe) {
        return autoUpdatablePlan({ kind: 'pip', label: 'pip' }, `"${pythonExe}" -m pip install -U "yt-dlp[default]"`, {
          command: pythonExe,
          args: ['-m', 'pip', 'install', '-U', 'yt-dlp[default]'],
        });
      }
    }
  }

  return unknownPlan(binary);
}

async function detectPosixPlan(
  platform: 'darwin' | 'linux',
  env: HostEnv,
  binary: ManagedBinaryName,
  resolvedPath: string,
  realPath: string,
): Promise<ToolInstallPlan> {
  const candidates = [realPath, resolvedPath];
  const posixPaths = candidates.map(normalizePosix);
  const lowerPaths = posixPaths.map((p) => p.toLowerCase());

  const homebrewPrefixes = [
    ...(env.HOMEBREW_PREFIX ? [normalizePosix(env.HOMEBREW_PREFIX).replace(/\/+$/, '')] : []),
    ...(platform === 'darwin'
      ? ['/opt/homebrew', '/usr/local/Cellar', '/usr/local/opt']
      : ['/home/linuxbrew/.linuxbrew']),
  ];
  const isHomebrew = posixPaths.some((p) =>
    homebrewPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)),
  );
  if (isHomebrew) {
    const formula = extractHomebrewFormula(realPath) ?? extractHomebrewFormula(resolvedPath) ?? binary;
    return autoUpdatablePlan({ kind: 'homebrew', label: 'Homebrew' }, `brew upgrade ${formula}`, {
      command: 'brew',
      args: ['upgrade', formula],
    });
  }

  if (platform === 'darwin' && posixPaths.some((p) => p.startsWith('/opt/local/'))) {
    return manualCommandPlan(
      { kind: 'macports', label: 'MacPorts' },
      `sudo port upgrade ${binary}`,
      'MacPorts 升级需要管理员权限，请在终端中运行。',
    );
  }

  const pipxOrUv = detectPipxOrUv(binary, lowerPaths);
  if (pipxOrUv) return pipxOrUv;

  if (platform === 'linux' && posixPaths.some((p) => p.startsWith('/snap/'))) {
    return manualCommandPlan(
      { kind: 'snap', label: 'Snap' },
      `sudo snap refresh ${binary}`,
      'Snap 升级需要管理员权限，请在终端中运行。',
    );
  }

  if (binary === 'yt-dlp') {
    for (const candidate of posixPaths) {
      if (CONDA_PATH_RE.test(candidate)) continue;
      const dir = path.posix.dirname(candidate);
      const isSystemBin =
        dir === '/usr/bin' ||
        dir === '/bin' ||
        dir === '/usr/local/bin' ||
        dir === '/snap/bin' ||
        dir === '/opt/local/bin';
      if (isSystemBin || path.posix.basename(dir) !== 'bin') continue;
      if (await isCondaEnv(path.posix.dirname(dir))) continue;
      const py3 = path.posix.join(dir, 'python3');
      const py = path.posix.join(dir, 'python');
      let pythonBin: string | null = null;
      if (await fileExists(py3)) pythonBin = py3;
      else if (await fileExists(py)) pythonBin = py;
      else if (/\/\.?venv\/|\/virtualenv\//i.test(candidate)) pythonBin = py3;
      if (pythonBin) {
        return autoUpdatablePlan({ kind: 'pip', label: 'pip' }, `"${pythonBin}" -m pip install -U "yt-dlp[default]"`, {
          command: pythonBin,
          args: ['-m', 'pip', 'install', '-U', 'yt-dlp[default]'],
        });
      }
    }
  }

  if (platform === 'linux' && posixPaths.some((p) => p.startsWith('/usr/bin/') || p.startsWith('/bin/'))) {
    const example =
      binary === 'ffmpeg' ? 'sudo apt install --only-upgrade ffmpeg' : 'sudo apt install --only-upgrade yt-dlp';
    return {
      installSource: { kind: 'system', label: '系统包管理器' },
      canAutoUpdate: false,
      upgradeCommand: null,
      upgradeInstruction: `用发行版包管理器升级（如 ${example}）`,
      upgradeNote: '系统包管理器升级通常需要管理员权限，请在终端中使用发行版包管理器更新。',
      exec: null,
    };
  }

  return unknownPlan(binary);
}

export async function detectToolInstallPlan(
  platform: HostPlatformName,
  env: HostEnv,
  binary: ManagedBinaryName,
  resolvedPath: string,
): Promise<ToolInstallPlan> {
  const realPath = await safeRealpath(resolvedPath);
  if (platform === 'win32') {
    return detectWindowsPlan(binary, resolvedPath, realPath);
  }
  return detectPosixPlan(platform, env, binary, resolvedPath, realPath);
}
