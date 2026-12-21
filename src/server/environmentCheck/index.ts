import type {
  AppConfig,
  ToolCheck,
  EnvironmentCheckResult,
  EnvironmentCheckStatus,
  HostPlatformName,
  ManagedBinaryName,
  ToolVersionBaseline,
} from '../../shared/types.js';
import { probeFfmpeg, probeYtDlp, type BinaryVersionResult } from './binaryLookup.js';
import type { HostPlatform } from '../hostPlatform.js';
import { isTranslationConfigured } from '../settings/index.js';
import { isRecord } from '../../shared/guards.js';
import type { Clock } from '../clock.js';

export { resolveManagedBinary, resolveFfmpegLocation } from './binaryLookup.js';

export interface EnvironmentCheckOptions {
  refreshLatestRelease: boolean;
}

export interface EnvironmentCheck {
  run(options: EnvironmentCheckOptions): Promise<EnvironmentCheckResult>;
}

export interface EnvironmentCheckDeps {
  readConfig: () => Promise<AppConfig>;
  hostPlatform: HostPlatform;
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
}

function toolCheckOf(
  platform: HostPlatformName,
  binary: ManagedBinaryName,
  check: BinaryVersionResult,
  customPath: string,
  assessment: ToolVersionAssessment,
): ToolCheck {
  return {
    available: check.available,
    version: check.version,
    resolvedPath: check.resolvedPath,
    customPath,
    ...toolGuidanceFor(platform, binary),
    outdated: assessment.outdated,
    versionBaseline: assessment.versionBaseline,
    ...(check.error ? { error: check.error } : {}),
  };
}

function statusOf(binaries: ToolCheck[], translationConfigured: boolean): EnvironmentCheckStatus {
  if (binaries.some((binary) => !binary.available)) return 'tools_missing';
  if (binaries.some((binary) => binary.outdated)) return 'tools_outdated';
  return translationConfigured ? 'ready' : 'translation_unconfigured';
}

export function createEnvironmentCheck(deps: EnvironmentCheckDeps): EnvironmentCheck {
  const { readConfig, hostPlatform } = deps;
  const ytDlpLatestRelease = createYtDlpLatestRelease({
    fetchLatest: deps.fetchLatestYtDlpRelease ?? (() => fetchLatestYtDlpRelease()),
    clock: hostPlatform.clock,
  });

  const assessYtDlp = async (check: BinaryVersionResult, refresh: boolean): Promise<ToolVersionAssessment> => {
    const latest = check.available ? await ytDlpLatestRelease.lookup({ refresh }) : null;
    return assessYtDlpVersion(check, latest, hostPlatform.clock.now());
  };

  return {
    async run({ refreshLatestRelease }) {
      const config = await readConfig();
      const ytDlpPath = config.binaries.ytDlpPath.trim() || undefined;
      const ffmpegPath = config.binaries.ffmpegPath.trim() || undefined;
      const [ytDlpCheck, ffmpegCheck] = await Promise.all([
        probeYtDlp(hostPlatform, ytDlpPath),
        probeFfmpeg(hostPlatform, ffmpegPath),
      ]);

      const translationConfigured = isTranslationConfigured(config);
      const ytDlp = toolCheckOf(
        hostPlatform.platform,
        'yt-dlp',
        ytDlpCheck,
        config.binaries.ytDlpPath,
        await assessYtDlp(ytDlpCheck, refreshLatestRelease),
      );
      const ffmpeg = toolCheckOf(
        hostPlatform.platform,
        'ffmpeg',
        ffmpegCheck,
        config.binaries.ffmpegPath,
        assessFfmpegVersion(ffmpegCheck),
      );
      return {
        status: statusOf([ytDlp, ffmpeg], translationConfigured),
        platform: hostPlatform.platform,
        ytDlp,
        ffmpeg,
        deepseek: { configured: translationConfigured, model: config.deepseek.model },
      };
    },
  };
}

interface ToolVersionAssessment {
  outdated: boolean;
  versionBaseline: ToolVersionBaseline | null;
}

const FFMPEG_MINIMUM_VERSION = [5, 0, 0] as const;
const FFMPEG_MINIMUM_LABEL = '5.0';
const FFMPEG_MINIMUM_RELEASE_DATE = '2022-01-14';

const DATED_GIT_BUILD = /^(\d{4}-\d{2}-\d{2})-git/;
const NUMBERED_RELEASE = /^n?(\d+)\.(\d+)(?:\.(\d+))?/;

function isBelowFfmpegMinimum(version: string): boolean {
  const dated = DATED_GIT_BUILD.exec(version);
  if (dated) return (dated[1] ?? '') < FFMPEG_MINIMUM_RELEASE_DATE;
  const numbered = NUMBERED_RELEASE.exec(version);
  if (!numbered) return false;
  const parts = [numbered[1], numbered[2], numbered[3]].map((part) => Number(part ?? 0));
  for (const [index, minimum] of FFMPEG_MINIMUM_VERSION.entries()) {
    const part = parts[index] ?? 0;
    if (part !== minimum) return part < minimum;
  }
  return false;
}

const YT_DLP_RELEASE_DATE = /^(\d{4})\.(\d{1,2})\.(\d{1,2})/;

function ytDlpReleaseDateOf(version: string): string | null {
  const match = YT_DLP_RELEASE_DATE.exec(version.trim());
  if (!match) return null;
  const [, year = '', month = '', day = ''] = match;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

const YT_DLP_ESTIMATE_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;

function isOlderThanEstimateMaxAge(releaseDate: string, nowMs: number): boolean {
  return nowMs - Date.parse(`${releaseDate}T00:00:00Z`) > YT_DLP_ESTIMATE_MAX_AGE_MS;
}

type ProbedVersion = Pick<BinaryVersionResult, 'available' | 'version'>;

function assessYtDlpVersion(check: ProbedVersion, latestRelease: string | null, nowMs: number): ToolVersionAssessment {
  const localDate = check.version === null ? null : ytDlpReleaseDateOf(check.version);
  if (latestRelease === null) {
    return {
      outdated: check.available && localDate !== null && isOlderThanEstimateMaxAge(localDate, nowMs),
      versionBaseline: { kind: 'latest', version: null, isEstimate: true },
    };
  }
  const latestDate = ytDlpReleaseDateOf(latestRelease);
  return {
    outdated: check.available && localDate !== null && latestDate !== null && localDate < latestDate,
    versionBaseline: { kind: 'latest', version: latestRelease, isEstimate: false },
  };
}

function assessFfmpegVersion(check: ProbedVersion): ToolVersionAssessment {
  return {
    outdated: check.available && check.version !== null && isBelowFfmpegMinimum(check.version),
    versionBaseline: { kind: 'minimum', version: FFMPEG_MINIMUM_LABEL },
  };
}

interface ToolGuidance {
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

function toolGuidanceFor(platform: HostPlatformName, binary: ManagedBinaryName): ToolGuidance {
  const steps = packageStepsOf(PACKAGE_METHODS[platform][binary]);
  return {
    ...steps,
    installHint: `未检测到 ${binary}。可${steps.installInstruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
    upgradeNote: UPGRADE_NOTE[binary],
  };
}

const YT_DLP_LATEST_RELEASE_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const YT_DLP_LATEST_RELEASE_TIMEOUT_MS = 3000;
const SUCCESS_CACHE_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_MS = 30 * 60 * 1000;

export type FetchLatestYtDlpRelease = () => Promise<string | null>;

interface YtDlpLatestReleaseSource {
  url?: string;
  timeoutMs?: number;
}

export async function fetchLatestYtDlpRelease(source: YtDlpLatestReleaseSource = {}): Promise<string | null> {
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

interface YtDlpLatestRelease {
  lookup(options: { refresh: boolean }): Promise<string | null>;
}

function createYtDlpLatestRelease(deps: { fetchLatest: FetchLatestYtDlpRelease; clock: Clock }): YtDlpLatestRelease {
  let cached: { version: string | null; fetchedAt: number } | null = null;

  const query = async (): Promise<string | null> => {
    try {
      return await deps.fetchLatest();
    } catch {
      return null;
    }
  };

  const isFresh = (entry: { version: string | null; fetchedAt: number }): boolean =>
    deps.clock.now() - entry.fetchedAt < (entry.version === null ? FAILURE_CACHE_MS : SUCCESS_CACHE_MS);

  return {
    async lookup({ refresh }) {
      if (!refresh && cached && isFresh(cached)) {
        return cached.version;
      }
      const version = await query();
      cached = { version, fetchedAt: deps.clock.now() };
      return version;
    },
  };
}
