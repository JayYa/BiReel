import type {
  AppConfig,
  BinaryHealth,
  HealthResponse,
  HealthStatus,
  HostPlatformName,
  ManagedBinaryName,
} from '../../shared/types.js';
import type { BinaryVersionResult, HostAdapter } from '../hostAdapter.js';
import type { HostPlatform } from '../hostPlatform.js';
import { toolGuidanceFor } from './toolGuidance.js';
import { assessFfmpegVersion, assessYtDlpVersion, type ToolVersionAssessment } from './toolVersions.js';
import { createYtDlpLatestRelease } from './ytDlpLatestRelease.js';

export interface EnvironmentCheckOptions {
  refreshLatestRelease: boolean;
}

export type EnvironmentCheckResult = Omit<HealthResponse, 'folderPicker'>;

export interface EnvironmentCheck {
  run(options: EnvironmentCheckOptions): Promise<EnvironmentCheckResult>;
}

export interface EnvironmentCheckDeps {
  hostAdapter: Pick<HostAdapter, 'checkYtDlp' | 'checkFfmpeg' | 'fetchLatestYtDlpRelease'>;
  readConfig: () => Promise<AppConfig>;
  hostPlatform: Pick<HostPlatform, 'platform' | 'clock'>;
}

export function isTranslationConfigured(config: AppConfig): boolean {
  const { apiKey, baseUrl, model } = config.deepseek;
  return [apiKey, baseUrl, model].every((value) => value.trim().length > 0);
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

function binaryHealthOf(
  platform: HostPlatformName,
  binary: ManagedBinaryName,
  check: BinaryVersionResult,
  customPath: string,
  assessment: ToolVersionAssessment,
): BinaryHealth {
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

function statusOf(binaries: BinaryHealth[], translationConfigured: boolean): HealthStatus {
  if (binaries.some((binary) => !binary.available)) return 'missing_dependencies';
  if (binaries.some((binary) => binary.outdated)) return 'tools_outdated';
  return translationConfigured ? 'ready' : 'translation_unconfigured';
}

export function createEnvironmentCheck(deps: EnvironmentCheckDeps): EnvironmentCheck {
  const { hostAdapter, readConfig, hostPlatform } = deps;
  const ytDlpLatestRelease = createYtDlpLatestRelease({ hostAdapter, clock: hostPlatform.clock });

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
        settleBinaryCheck(() => hostAdapter.checkYtDlp(ytDlpPath), ytDlpPath || 'yt-dlp'),
        settleBinaryCheck(() => hostAdapter.checkFfmpeg(ffmpegPath), ffmpegPath || 'ffmpeg'),
      ]);

      const translationConfigured = isTranslationConfigured(config);
      const ytDlp = binaryHealthOf(
        hostPlatform.platform,
        'yt-dlp',
        ytDlpCheck,
        config.binaries.ytDlpPath,
        await assessYtDlp(ytDlpCheck, refreshLatestRelease),
      );
      const ffmpeg = binaryHealthOf(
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
