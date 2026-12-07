import type {
  AppConfig,
  ToolCheck,
  EnvironmentCheckResult,
  EnvironmentCheckStatus,
  HostPlatformName,
  ManagedBinaryName,
} from '../../shared/types.js';
import { probeFfmpeg, probeYtDlp, type BinaryVersionResult } from '../managedBinaries.js';
import type { HostPlatform } from '../hostPlatform.js';
import { toolGuidanceFor } from './toolGuidance.js';
import { assessFfmpegVersion, assessYtDlpVersion, type ToolVersionAssessment } from './toolVersions.js';
import {
  createYtDlpLatestRelease,
  fetchLatestYtDlpRelease,
  type FetchLatestYtDlpRelease,
} from './ytDlpLatestRelease.js';

export { fetchLatestYtDlpRelease, type FetchLatestYtDlpRelease } from './ytDlpLatestRelease.js';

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

export function isTranslationConfigured(config: Pick<AppConfig, 'deepseek'>): boolean {
  return config.deepseek.apiKey.trim().length > 0;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function settleBinaryCheck(
  check: () => Promise<BinaryVersionResult>,
  fallbackPath: string,
): Promise<BinaryVersionResult> {
  try {
    return await check();
  } catch (err) {
    return { available: false, version: null, resolvedPath: fallbackPath, error: errorMessage(err) };
  }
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
        settleBinaryCheck(() => probeYtDlp(hostPlatform, ytDlpPath), ytDlpPath || 'yt-dlp'),
        settleBinaryCheck(() => probeFfmpeg(hostPlatform, ffmpegPath), ffmpegPath || 'ffmpeg'),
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
