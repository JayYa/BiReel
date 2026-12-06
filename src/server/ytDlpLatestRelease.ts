import type { Clock } from './clock.js';
import type { HostAdapter } from './hostAdapter.js';

const SUCCESS_CACHE_MS = 6 * 60 * 60 * 1000;

export interface YtDlpLatestRelease {
  lookup(options: { refresh: boolean }): Promise<string | null>;
}

export function createYtDlpLatestRelease(deps: {
  hostAdapter: Pick<HostAdapter, 'fetchLatestYtDlpRelease'>;
  clock: Clock;
}): YtDlpLatestRelease {
  let cached: { version: string; fetchedAt: number } | null = null;

  const query = async (): Promise<string | null> => {
    try {
      return await deps.hostAdapter.fetchLatestYtDlpRelease();
    } catch {
      return null;
    }
  };

  return {
    async lookup({ refresh }) {
      if (!refresh && cached && deps.clock.now() - cached.fetchedAt < SUCCESS_CACHE_MS) {
        return cached.version;
      }
      const version = await query();
      if (version !== null) cached = { version, fetchedAt: deps.clock.now() };
      return version;
    },
  };
}
