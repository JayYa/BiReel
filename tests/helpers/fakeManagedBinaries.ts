import type { ExecFileOptions } from 'node:child_process';
import type { CommandRunner, HostPlatform } from '../../src/server/hostPlatform.js';

export type FakeBinaryProbe = (command: string) => Promise<string>;

export interface FakeManagedBinaries {
  ytDlp?: FakeBinaryProbe;
  ffmpeg?: FakeBinaryProbe;
  filters?: FakeBinaryProbe;
}

export interface ManagedBinaryProbes {
  ytDlpPaths: string[];
  ffmpegPaths: string[];
}

interface FakeManagedBinaryCommands extends CommandRunner {
  readonly probes: ManagedBinaryProbes;
}

export function ytDlpReporting(version: string): FakeBinaryProbe {
  return async () => `${version}\n`;
}

export function ffmpegReporting(version: string): FakeBinaryProbe {
  return async () => `ffmpeg version ${version} Copyright (c) 2000-2026 the FFmpeg developers\n`;
}

function enoent(command: string): Error {
  return Object.assign(new Error(`spawn ${command} ENOENT`), {
    code: 'ENOENT',
  });
}

export const binaryNotFound: FakeBinaryProbe = async (command) => {
  throw enoent(command);
};

const PATH_LOOKUPS = new Set(['which', 'where.exe']);
const MANAGED_BINARIES = new Set(['yt-dlp', 'ffmpeg']);

function fakeManagedBinaryCommands(binaries: FakeManagedBinaries, fallback: CommandRunner): FakeManagedBinaryCommands {
  const probes: ManagedBinaryProbes = { ytDlpPaths: [], ffmpegPaths: [] };
  const ytDlp = binaries.ytDlp ?? ytDlpReporting('2026.08.19');
  const ffmpeg = binaries.ffmpeg ?? ffmpegReporting('7.1.1');
  return {
    probes,
    async execFile(command: string, args: readonly string[], options: ExecFileOptions) {
      const [first, ...rest] = args;
      if (rest.length === 0 && PATH_LOOKUPS.has(command) && first !== undefined && MANAGED_BINARIES.has(first)) {
        throw enoent(command);
      }
      if (rest.length === 0 && first === '--version') {
        probes.ytDlpPaths.push(command);
        return { stdout: await ytDlp(command), stderr: '' };
      }
      if (rest.length === 0 && first === '-version') {
        probes.ffmpegPaths.push(command);
        return { stdout: await ffmpeg(command), stderr: '' };
      }
      if (first === '-hide_banner' && rest.join(' ') === '-filters') {
        return {
          stdout: binaries.filters ? await binaries.filters(command) : ' .. ass V->V Render ASS subtitles',
          stderr: '',
        };
      }
      return fallback.execFile(command, args, options);
    },
    spawn(command, args, options) {
      return fallback.spawn(command, args, options);
    },
  };
}

export function withFakeManagedBinaries(
  host: HostPlatform,
  binaries: FakeManagedBinaries = {},
): { hostPlatform: HostPlatform; probes: ManagedBinaryProbes } {
  const commands = fakeManagedBinaryCommands(binaries, host.commands);
  return { hostPlatform: { ...host, commands }, probes: commands.probes };
}
