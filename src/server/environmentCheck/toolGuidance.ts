import type { HostPlatformName, ManagedBinaryName } from '../../shared/types.js';

export interface ToolGuidance {
  installCommand: string | null;
  installInstruction: string;
  installHint: string;
  upgradeCommand: string | null;
  upgradeInstruction: string;
  upgradeNote: string;
}

type PackageMethod =
  | { kind: 'command'; install: string; upgrade: string }
  | { kind: 'distroPackage'; installExample: string; upgradeExample: string };

const PACKAGE_METHODS: Record<HostPlatformName, Record<ManagedBinaryName, PackageMethod>> = {
  win32: {
    'yt-dlp': { kind: 'command', install: 'winget install yt-dlp.yt-dlp', upgrade: 'winget upgrade yt-dlp.yt-dlp' },
    ffmpeg: { kind: 'command', install: 'winget install Gyan.FFmpeg', upgrade: 'winget upgrade Gyan.FFmpeg' },
  },
  darwin: {
    'yt-dlp': { kind: 'command', install: 'brew install yt-dlp', upgrade: 'brew upgrade yt-dlp' },
    ffmpeg: { kind: 'command', install: 'brew install ffmpeg', upgrade: 'brew upgrade ffmpeg' },
  },
  linux: {
    'yt-dlp': { kind: 'command', install: 'pipx install yt-dlp', upgrade: 'pipx upgrade yt-dlp' },
    ffmpeg: {
      kind: 'distroPackage',
      installExample: 'sudo apt install ffmpeg',
      upgradeExample: 'sudo apt install --only-upgrade ffmpeg',
    },
  },
};

const UPGRADE_NOTE: Record<ManagedBinaryName, string> = {
  'yt-dlp': '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级；独立 exe 版可运行 yt-dlp -U 自更新。',
  ffmpeg: '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。',
};

interface PackageSteps {
  installCommand: string | null;
  installInstruction: string;
  upgradeCommand: string | null;
  upgradeInstruction: string;
}

function packageStepsOf(method: PackageMethod): PackageSteps {
  if (method.kind === 'command') {
    return {
      installCommand: method.install,
      installInstruction: `在终端运行 ${method.install} 安装`,
      upgradeCommand: method.upgrade,
      upgradeInstruction: `在终端运行 ${method.upgrade} 升级`,
    };
  }
  return {
    installCommand: null,
    installInstruction: `用发行版包管理器安装（如 ${method.installExample}）`,
    upgradeCommand: null,
    upgradeInstruction: `用发行版包管理器升级（如 ${method.upgradeExample}）`,
  };
}

export function toolGuidanceFor(platform: HostPlatformName, binary: ManagedBinaryName): ToolGuidance {
  const steps = packageStepsOf(PACKAGE_METHODS[platform][binary]);
  return {
    ...steps,
    installHint: `未检测到 ${binary}。可${steps.installInstruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
    upgradeNote: UPGRADE_NOTE[binary],
  };
}
