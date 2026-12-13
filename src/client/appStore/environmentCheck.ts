import type { EnvironmentCheckResult } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';

export type RecheckOutcome = 'applied' | 'failed' | 'superseded';

interface CheckUpdate {
  environmentCheck?: EnvironmentCheckResult;
  environmentCheckError: string | null;
}

export function createEnvironmentCheck(
  api: Pick<BiReelApiClient, 'fetchEnvironmentCheck'>,
  publish: (update: CheckUpdate) => void,
) {
  let revision = 0;
  let disposed = false;
  let retryUncached = false;

  const run = async (refresh: boolean): Promise<RecheckOutcome> => {
    if (disposed) return 'superseded';
    const request = ++revision;
    let result: EnvironmentCheckResult;
    try {
      result = await api.fetchEnvironmentCheck({ refresh });
    } catch (err) {
      if (disposed || request !== revision) return 'superseded';
      retryUncached = refresh;
      publish({ environmentCheckError: err instanceof Error && err.message.trim() ? err.message : '环境体检请求失败' });
      return 'failed';
    }
    if (disposed || request !== revision) return 'superseded';
    publish({ environmentCheck: result, environmentCheckError: null });
    return 'applied';
  };

  return {
    refresh() {
      run(false).catch(() => undefined);
    },
    recheck: () => run(true),
    retry: async () => {
      await run(retryUncached);
    },
    dispose() {
      disposed = true;
    },
  };
}
