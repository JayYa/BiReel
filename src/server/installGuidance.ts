import type { HostPlatformName, ManagedBinaryName } from '../shared/types.js';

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
      upgradeExample: 'sudo apt upgrade ffmpeg',
    },
  },
};

const UPGRADE_NOTE = '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。';

export function toolGuidanceFor(platform: HostPlatformName, binary: ManagedBinaryName): ToolGuidance {
  const method = PACKAGE_METHODS[platform][binary];
  const installInstruction =
    method.kind === 'command'
      ? `在终端运行 \`${method.install}\` 安装`
      : `用发行版包管理器安装（如 \`${method.installExample}\`）`;
  const upgradeInstruction =
    method.kind === 'command'
      ? `在终端运行 \`${method.upgrade}\` 升级`
      : `用发行版包管理器升级（如 \`${method.upgradeExample}\`）`;
  return {
    installCommand: method.kind === 'command' ? method.install : null,
    installInstruction,
    installHint: `未检测到 ${binary}。可${installInstruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
    upgradeCommand: method.kind === 'command' ? method.upgrade : null,
    upgradeInstruction,
    upgradeNote: UPGRADE_NOTE,
  };
}
