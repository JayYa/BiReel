import type { HostPlatformName, ManagedBinaryName } from '../shared/types.js';

export interface InstallGuidance {
  /** A command the user can copy into a terminal to install the binary; null when none fits every host. */
  installCommand: string | null;
  /** Short instruction phrase, e.g. "在终端运行 `brew install ffmpeg` 安装". */
  instruction: string;
  /** Full hint shown in the settings page when the binary is missing. */
  installHint: string;
}

type InstallMethod =
  | { kind: 'command'; command: string }
  /** No universal command (e.g. distro package managers differ); `example` is only illustrative. */
  | { kind: 'distroPackage'; example: string };

const INSTALL_METHODS: Record<HostPlatformName, Record<ManagedBinaryName, InstallMethod>> = {
  win32: {
    'yt-dlp': { kind: 'command', command: 'winget install yt-dlp.yt-dlp' },
    ffmpeg: { kind: 'command', command: 'winget install Gyan.FFmpeg' },
  },
  darwin: {
    'yt-dlp': { kind: 'command', command: 'brew install yt-dlp' },
    ffmpeg: { kind: 'command', command: 'brew install ffmpeg' },
  },
  linux: {
    'yt-dlp': { kind: 'command', command: 'pipx install yt-dlp' },
    ffmpeg: { kind: 'distroPackage', example: 'sudo apt install ffmpeg' },
  },
};

/** Platform-specific guidance for installing yt-dlp / ffmpeg. */
export function installGuidanceFor(
  platform: HostPlatformName,
  binary: ManagedBinaryName,
): InstallGuidance {
  const method = INSTALL_METHODS[platform][binary];
  const instruction =
    method.kind === 'command'
      ? `在终端运行 \`${method.command}\` 安装`
      : `用发行版包管理器安装（如 \`${method.example}\`）`;
  return {
    installCommand: method.kind === 'command' ? method.command : null,
    instruction,
    installHint: `未检测到 ${binary}。可${instruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
  };
}
