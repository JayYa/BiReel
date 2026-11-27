import type { HostPlatformName } from './hostPlatform.js';

export type ManagedBinaryName = 'yt-dlp' | 'ffmpeg';

export interface InstallGuidance {
  /** A command the user can copy into a terminal to install the binary. */
  installCommand: string;
  /** Short instruction phrase, e.g. "运行 `brew install ffmpeg` 安装". */
  instruction: string;
  /** Full hint shown in the settings page when the binary is missing. */
  installHint: string;
}

const INSTALL_COMMANDS: Record<HostPlatformName, Record<ManagedBinaryName, string>> = {
  win32: { 'yt-dlp': 'winget install yt-dlp.yt-dlp', ffmpeg: 'winget install Gyan.FFmpeg' },
  darwin: { 'yt-dlp': 'brew install yt-dlp', ffmpeg: 'brew install ffmpeg' },
  linux: { 'yt-dlp': 'pipx install yt-dlp', ffmpeg: 'sudo apt install ffmpeg' },
};

/** Platform-specific guidance for installing yt-dlp / ffmpeg. */
export function installGuidanceFor(
  platform: HostPlatformName,
  binary: ManagedBinaryName,
): InstallGuidance {
  const installCommand = INSTALL_COMMANDS[platform][binary];
  const instruction =
    platform === 'linux' && binary === 'ffmpeg'
      ? `用发行版包管理器安装（如 \`${installCommand}\`）`
      : `在终端运行 \`${installCommand}\` 安装`;
  return {
    installCommand,
    instruction,
    installHint: `未检测到 ${binary}。可${instruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
  };
}
