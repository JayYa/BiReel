import type { ToolVersionBaseline } from '../shared/types.js';

export interface ToolVersionAssessment {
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

export function assessYtDlpVersion(
  available: boolean,
  version: string | null,
  latestRelease: string | null,
  nowMs: number,
): ToolVersionAssessment {
  const localDate = version === null ? null : ytDlpReleaseDateOf(version);
  if (latestRelease === null) {
    return {
      outdated: available && localDate !== null && isOlderThanEstimateMaxAge(localDate, nowMs),
      versionBaseline: { kind: 'latest', version: null, isEstimate: true },
    };
  }
  const latestDate = ytDlpReleaseDateOf(latestRelease);
  return {
    outdated: available && localDate !== null && latestDate !== null && localDate < latestDate,
    versionBaseline: { kind: 'latest', version: latestRelease, isEstimate: false },
  };
}

export function assessFfmpegVersion(available: boolean, version: string | null): ToolVersionAssessment {
  return {
    outdated: available && version !== null && isBelowFfmpegMinimum(version),
    versionBaseline: { kind: 'minimum', version: FFMPEG_MINIMUM_LABEL },
  };
}
