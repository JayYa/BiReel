import { isRecord } from '../../shared/guards.js';
import type { Clock } from '../clock.js';

const YT_DLP_LATEST_RELEASE_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const YT_DLP_LATEST_RELEASE_TIMEOUT_MS = 3000;
const SUCCESS_CACHE_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_MS = 30 * 60 * 1000;

export type FetchLatestYtDlpRelease = () => Promise<string | null>;

export interface YtDlpLatestReleaseSource {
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

export interface YtDlpLatestRelease {
  lookup(options: { refresh: boolean }): Promise<string | null>;
}

export function createYtDlpLatestRelease(deps: {
  fetchLatest: FetchLatestYtDlpRelease;
  clock: Clock;
}): YtDlpLatestRelease {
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
