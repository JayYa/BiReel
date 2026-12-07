import type { Clock } from '../clock.js';
import type { HostAdapter } from '../hostAdapter.js';

const SUCCESS_CACHE_MS = 6 * 60 * 60 * 1000;
const FAILURE_CACHE_MS = 30 * 60 * 1000;

export interface YtDlpLatestRelease {
  lookup(options: { refresh: boolean }): Promise<string | null>;
}

export function createYtDlpLatestRelease(deps: {
  hostAdapter: Pick<HostAdapter, 'fetchLatestYtDlpRelease'>;
  clock: Clock;
}): YtDlpLatestRelease {
  let cached: { version: string | null; fetchedAt: number } | null = null;

  const query = async (): Promise<string | null> => {
    try {
      return await deps.hostAdapter.fetchLatestYtDlpRelease();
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
