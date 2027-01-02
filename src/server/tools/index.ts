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
import {
  resolveManagedBinary,
  resolveFfmpegLocation,
  hasAssFilter,
  probeFfmpeg,
  probeYtDlp,
  type BinaryVersionResult,
} from './binaryLookup.js';
import { detectToolInstallPlan, type ToolInstallPlan } from './installSource.js';

import { ToolAccess } from './access.js';
export { ToolUpdateInProgressError } from './access.js';
import { createToolUpdater, type ToolUpdater } from './toolUpdater.js';

export type FetchLatestYtDlpRelease = () => Promise<string | null>;

export interface ManagedTools {
  updates: ToolUpdater;
  resolveYtDlp(customPathOverride?: string): Promise<string>;
  resolveFfmpeg(): Promise<string>;
  resolveFfmpegLocation(): Promise<string | undefined>;
  checkExportFfmpeg(needsAssFilter: boolean): Promise<{ ffmpegAvailable: boolean; assFilter: boolean }>;
  withToolStageAccess: ToolAccess['withToolStageAccess'];
  checkEnvironment(options: { refreshLatestRelease: boolean }): Promise<EnvironmentCheckResult>;
}

export interface ManagedToolsDeps {
  hasActiveToolStage?: () => Promise<boolean>;
  readConfig: () => Promise<AppConfig>;
  hostPlatform: HostPlatform;
  fetchLatestYtDlpRelease?: FetchLatestYtDlpRelease;
}

const FFMPEG_MIN_VERSION = [5, 0, 0] as const;
const YT_DLP_ESTIMATE_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
const SUCCESS_CACHE_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_MS = 30 * 60 * 1000;

const INSTALL_METHODS: Record<HostPlatformName, Record<ManagedBinaryName, { command: boolean; install: string }>> = {
  win32: {
    'yt-dlp': { command: true, install: 'winget install yt-dlp.yt-dlp' },
    ffmpeg: { command: true, install: 'winget install Gyan.FFmpeg' },
  },
  darwin: {
    'yt-dlp': { command: true, install: 'brew install yt-dlp' },
    ffmpeg: { command: true, install: 'brew install ffmpeg' },
  },
  linux: {
    'yt-dlp': { command: true, install: 'pipx install yt-dlp' },
    ffmpeg: { command: false, install: 'sudo apt install ffmpeg' },
  },
};

function installGuidanceFor(platform: HostPlatformName, binary: ManagedBinaryName) {
  const m = INSTALL_METHODS[platform][binary];
  const installInstruction = m.command ? `在终端运行 ${m.install} 安装` : `用发行版包管理器安装（如 ${m.install}）`;
  return {
    installCommand: m.command ? m.install : null,
    installInstruction,
    installHint: `未检测到 ${binary}。可${installInstruction}（安装后重开终端/重启 BiReel），或在下方填写自定义 ${binary} 路径。`,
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
  plan: ToolInstallPlan | null,
  outdated: boolean,
  versionBaseline: ToolVersionBaseline | null,
): ToolCheck {
  return {
    available: check.available,
    version: check.version,
    resolvedPath: check.resolvedPath,
    customPath,
    installSource: plan?.installSource ?? null,
    ...installGuidanceFor(platform, binary),
    outdated,
    versionBaseline,
    canAutoUpdate: plan?.canAutoUpdate ?? false,
    upgradeCommand: plan?.upgradeCommand ?? null,
    upgradeInstruction: plan?.upgradeInstruction ?? '',
    upgradeNote: plan?.upgradeNote ?? '',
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

export function createManagedTools(deps: ManagedToolsDeps): ManagedTools {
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

  async function probeTool(config: AppConfig, tool: ManagedBinaryName, refresh: boolean) {
    const { customPath, probe } =
      tool === 'yt-dlp'
        ? { customPath: config.binaries.ytDlpPath, probe: probeYtDlp }
        : { customPath: config.binaries.ffmpegPath, probe: probeFfmpeg };
    const result = await probe(hostPlatform, customPath.trim() || undefined);
    const [plan, latest] = await Promise.all([
      result.available
        ? detectToolInstallPlan(hostPlatform.platform, hostPlatform.env, tool, result.resolvedPath)
        : null,
      result.available && tool === 'yt-dlp' ? lookupLatest(refresh) : null,
    ]);
    const baseline: ToolVersionBaseline =
      tool === 'yt-dlp'
        ? { kind: 'latest', version: latest, isEstimate: latest === null }
        : { kind: 'minimum', version: '5.0' };
    const outdated =
      result.available &&
      result.version !== null &&
      (baseline.kind === 'latest'
        ? isYtDlpOutdated(result.version, baseline.version)
        : isBelowFfmpegMinimum(result.version));
    const check = toolCheckOf(hostPlatform.platform, tool, result, customPath, plan, outdated, baseline);
    return { check, plan };
  }
  function isYtDlpOutdated(version: string, latest: string | null) {
    const localDate = ytDlpReleaseDateOf(version);
    if (!localDate) return false;
    if (latest === null)
      return hostPlatform.clock.now() - Date.parse(localDate + 'T00:00:00Z') > YT_DLP_ESTIMATE_MAX_AGE_MS;
    const latestDate = ytDlpReleaseDateOf(latest);
    return latestDate !== null && localDate < latestDate;
  }
  const access = new ToolAccess(deps.hasActiveToolStage);
  return {
    withToolStageAccess: (work) => access.withToolStageAccess(work),

    async resolveYtDlp(customPathOverride) {
      return resolveManagedBinary(
        hostPlatform,
        'yt-dlp',
        customPathOverride?.trim() || (await readConfig()).binaries.ytDlpPath,
      );
    },
    async resolveFfmpeg() {
      return resolveManagedBinary(hostPlatform, 'ffmpeg', (await readConfig()).binaries.ffmpegPath);
    },
    async resolveFfmpegLocation() {
      return resolveFfmpegLocation(hostPlatform, (await readConfig()).binaries.ffmpegPath);
    },
    async checkExportFfmpeg(needsAssFilter) {
      const ffmpeg = await probeFfmpeg(hostPlatform, (await readConfig()).binaries.ffmpegPath);
      return {
        ffmpegAvailable: ffmpeg.available,
        assFilter: ffmpeg.available && needsAssFilter && (await hasAssFilter(hostPlatform, ffmpeg.resolvedPath)),
      };
    },
    updates: createToolUpdater({
      hostPlatform,
      access,
      probe: async (tool) => probeTool(await readConfig(), tool, false),
    }),
    async checkEnvironment({ refreshLatestRelease }) {
      const config = await readConfig();
      const [{ check: ytDlp }, { check: ffmpeg }] = await Promise.all([
        probeTool(config, 'yt-dlp', refreshLatestRelease),
        probeTool(config, 'ffmpeg', false),
      ]);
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
