import { isRecord } from '../../shared/guards.js';
import type {
  AppConfig,
  EnvironmentCheckResult,
  EnvironmentCheckStatus,
  HostPlatformName,
  ManagedBinaryName,
  ToolCheck,
  ToolVersionBaseline,
} from '../../shared/types.js';
import type { HostPlatform } from '../hostPlatform.js';
import { isTranslationConfigured } from '../settings/index.js';
import { hasAssFilter, probeFfmpeg, probeYtDlp, type BinaryVersionResult } from './binaryLookup.js';

export { hasAssFilter, probeFfmpeg, resolveManagedBinary, resolveFfmpegLocation } from './binaryLookup.js';

export type FetchLatestYtDlpRelease = () => Promise<string | null>;

export interface EnvironmentCheck {
  run(options: { refreshLatestRelease: boolean }): Promise<EnvironmentCheckResult>;
}

export interface EnvironmentCheckDeps {
  readConfig: () => Promise<AppConfig>;
  hostPlatform: HostPlatform;
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
}

const FFMPEG_MIN_VERSION = [5, 0, 0] as const;
const YT_DLP_ESTIMATE_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
const SUCCESS_CACHE_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_MS = 30 * 60 * 1000;

const PACKAGE_METHODS: Record<
  HostPlatformName,
  Record<ManagedBinaryName, { command: boolean; install: string; upgrade: string }>
> = {
  win32: {
    'yt-dlp': { command: true, install: 'winget install yt-dlp.yt-dlp', upgrade: 'winget upgrade yt-dlp.yt-dlp' },
    ffmpeg: { command: true, install: 'winget install Gyan.FFmpeg', upgrade: 'winget upgrade Gyan.FFmpeg' },
  },
  darwin: {
    'yt-dlp': { command: true, install: 'brew install yt-dlp', upgrade: 'brew upgrade yt-dlp' },
    ffmpeg: { command: true, install: 'brew install ffmpeg', upgrade: 'brew upgrade ffmpeg' },
  },
  linux: {
    'yt-dlp': { command: true, install: 'pipx install yt-dlp', upgrade: 'pipx upgrade yt-dlp' },
    ffmpeg: { command: false, install: 'sudo apt install ffmpeg', upgrade: 'sudo apt install --only-upgrade ffmpeg' },
  },
};

function toolGuidanceFor(platform: HostPlatformName, binary: ManagedBinaryName) {
  const m = PACKAGE_METHODS[platform][binary];
  const installInstruction = m.command ? `在终端运行 ${m.install} 安装` : `用发行版包管理器安装（如 ${m.install}）`;
  return {
    installCommand: m.command ? m.install : null,
    installInstruction,
    installHint: `未检测到 ${binary}。可${installInstruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
    upgradeCommand: m.command ? m.upgrade : null,
    upgradeInstruction: m.command ? `在终端运行 ${m.upgrade} 升级` : `用发行版包管理器升级（如 ${m.upgrade}）`,
    upgradeNote:
      binary === 'yt-dlp'
        ? '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级；独立 exe 版可运行 yt-dlp -U 自更新。'
        : '如果不是用 winget/brew/pipx 安装的，请用原来的安装方式升级。',
  };
}

function isBelowFfmpegMinimum(version: string): boolean {
  const dated = /^(\d{4}-\d{2}-\d{2})-git/.exec(version);
  if (dated) return (dated[1] ?? '') < '2022-01-14';
  const numbered = /^n?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!numbered) return false;
  const parts = [numbered[1], numbered[2], numbered[3]].map((p) => Number(p ?? 0));
  for (const [i, min] of FFMPEG_MIN_VERSION.entries()) {
    const part = parts[i] ?? 0;
    if (part !== min) return part < min;
  }
  return false;
}

function ytDlpReleaseDateOf(version: string): string | null {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})/.exec(version.trim());
  if (!match) return null;
  const [, year = '', month = '', day = ''] = match;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function toolCheckOf(
  platform: HostPlatformName,
  binary: ManagedBinaryName,
  check: BinaryVersionResult,
  customPath: string,
  outdated: boolean,
  versionBaseline: ToolVersionBaseline | null,
): ToolCheck {
  return {
    available: check.available,
    version: check.version,
    resolvedPath: check.resolvedPath,
    customPath,
    ...toolGuidanceFor(platform, binary),
    outdated,
    versionBaseline,
    ...(check.error ? { error: check.error } : {}),
  };
}

export async function fetchLatestYtDlpRelease(
  source: { url?: string; timeoutMs?: number } = {},
): Promise<string | null> {
  try {
    const response = await fetch(source.url ?? 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BiReel' },
      signal: AbortSignal.timeout(source.timeoutMs ?? 3000),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isRecord(body) && typeof body.tag_name === 'string' && body.tag_name.trim() ? body.tag_name.trim() : null;
  } catch {
    return null;
  }
}

export function createEnvironmentCheck(deps: EnvironmentCheckDeps): EnvironmentCheck {
  const { readConfig, hostPlatform } = deps;
  const fetchLatest = deps.fetchLatestYtDlpRelease ?? (() => fetchLatestYtDlpRelease());
  let cached: { version: string | null; fetchedAt: number } | null = null;

  const lookupLatest = async (refresh: boolean): Promise<string | null> => {
    const now = hostPlatform.clock.now();
    if (
      !refresh &&
      cached &&
      now - cached.fetchedAt < (cached.version === null ? FAILURE_CACHE_MS : SUCCESS_CACHE_MS)
    ) {
      return cached.version;
    }
    const version = await fetchLatest().catch(() => null);
    cached = { version, fetchedAt: hostPlatform.clock.now() };
    return version;
  };

  return {
    async run({ refreshLatestRelease }) {
      const config = await readConfig();
      const [ytDlpCheck, ffmpegCheck] = await Promise.all([
        probeYtDlp(hostPlatform, config.binaries.ytDlpPath.trim() || undefined),
        probeFfmpeg(hostPlatform, config.binaries.ffmpegPath.trim() || undefined),
      ]);
      const latest = ytDlpCheck.available ? await lookupLatest(refreshLatestRelease) : null;
      const localDate = ytDlpCheck.version === null ? null : ytDlpReleaseDateOf(ytDlpCheck.version);
      const latestDate = latest === null ? null : ytDlpReleaseDateOf(latest);
      const ytDlpOutdated =
        ytDlpCheck.available &&
        localDate !== null &&
        (latest === null
          ? hostPlatform.clock.now() - Date.parse(`${localDate}T00:00:00Z`) > YT_DLP_ESTIMATE_MAX_AGE_MS
          : latestDate !== null && localDate < latestDate);
      const ytDlp = toolCheckOf(hostPlatform.platform, 'yt-dlp', ytDlpCheck, config.binaries.ytDlpPath, ytDlpOutdated, {
        kind: 'latest',
        version: latest,
        isEstimate: latest === null,
      });
      const ffmpeg = toolCheckOf(
        hostPlatform.platform,
        'ffmpeg',
        ffmpegCheck,
        config.binaries.ffmpegPath,
        ffmpegCheck.available && ffmpegCheck.version !== null && isBelowFfmpegMinimum(ffmpegCheck.version),
        { kind: 'minimum', version: '5.0' },
      );
      const translationConfigured = isTranslationConfigured(config);
      const status: EnvironmentCheckStatus =
        !ytDlp.available || !ffmpeg.available
          ? 'tools_missing'
          : ytDlp.outdated || ffmpeg.outdated
            ? 'tools_outdated'
            : translationConfigured
              ? 'ready'
              : 'translation_unconfigured';
      return {
        status,
        platform: hostPlatform.platform,
        ytDlp,
        ffmpeg: { ...ffmpeg, assFilter: ffmpeg.available && (await hasAssFilter(hostPlatform, ffmpeg.resolvedPath)) },
        deepseek: { configured: translationConfigured, model: config.deepseek.model },
      };
    },
  };
}
