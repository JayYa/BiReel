import type { EnvironmentCheckResult, ToolUpdateSnapshot } from '../../shared/types.js';
import type { BiReelApiClient } from '../api.js';
import type { AppStore, AppStoreSnapshot, RecheckOutcome } from './store.js';
import { createRequestGuard } from './requestGuard.js';
type EnvironmentState = Pick<
  AppStoreSnapshot,
  'environmentCheck' | 'environmentCheckError' | 'toolUpdate' | 'toolUpdateError'
>;
type EnvironmentApi = Pick<
  AppStore,
  'recheckEnvironmentCheckUncached' | 'retryEnvironmentCheck' | 'startToolUpdate' | 'cancelToolUpdate'
>;
function messageOf(err: unknown, fallback: string): string {
  return Error.isError(err) ? err.message : fallback;
}

export function createEnvironmentSlice(
  api: BiReelApiClient,
  getSnapshot: () => EnvironmentState,
  publish: (patch: Partial<EnvironmentState>) => void,
  isDisposed: () => boolean,
) {
  const checks = createRequestGuard();
  let retryCheckUncached = false;
  let lastRecheckedUpdateId: string | null = null;
  let initialUpdateId: string | null = null;

  const runEnvironmentCheck = async (refresh: boolean): Promise<RecheckOutcome> => {
    if (isDisposed()) return 'superseded';
    const isCurrent = checks.begin();
    let result: EnvironmentCheckResult;
    try {
      result = await api.fetchEnvironmentCheck({ refresh });
    } catch (err) {
      if (isDisposed() || !isCurrent()) return 'superseded';
      retryCheckUncached = refresh;
      publish({ environmentCheckError: Error.isError(err) && err.message.trim() ? err.message : '环境体检请求失败' });
      return 'failed';
    }
    if (isDisposed() || !isCurrent()) return 'superseded';
    publish({ environmentCheck: result, environmentCheckError: null });
    return 'applied';
  };

  const applyToolUpdate = (update: ToolUpdateSnapshot | null) => {
    if (isDisposed()) return;
    const prev = getSnapshot().toolUpdate;
    if (update && prev && prev.id === update.id) {
      if (prev.status !== 'running' && update.status === 'running') return;
      if (prev.status === 'running' && update.status === 'running' && update.output.length < prev.output.length) {
        return;
      }
    }
    publish({ toolUpdate: update, ...(update ? { toolUpdateError: null } : {}) });
    if (
      update &&
      update.status === 'succeeded' &&
      update.id !== initialUpdateId &&
      lastRecheckedUpdateId !== update.id
    ) {
      lastRecheckedUpdateId = update.id;
      runEnvironmentCheck(true).catch(() => undefined);
    }
  };

  function loadInitial(isCurrent: () => boolean) {
    runEnvironmentCheck(false).catch(() => undefined);
    api
      .fetchToolUpdate()
      .then((res) => {
        if (isCurrent() && !isDisposed() && getSnapshot().toolUpdate === null && res.update !== null) {
          if (res.update.status === 'succeeded') initialUpdateId = res.update.id;
          publish({ toolUpdate: res.update });
        }
      })
      .catch(() => undefined);
  }
  const actions: EnvironmentApi = {
    recheckEnvironmentCheckUncached: () => runEnvironmentCheck(true),
    async retryEnvironmentCheck() {
      await runEnvironmentCheck(retryCheckUncached);
    },

    async startToolUpdate(tool) {
      publish({ toolUpdateError: null });
      try {
        const update = await api.startToolUpdate(tool);
        applyToolUpdate(update);
      } catch (err) {
        publish({ toolUpdateError: messageOf(err, '启动工具更新失败') });
      }
    },

    async cancelToolUpdate() {
      try {
        const update = await api.cancelToolUpdate();
        applyToolUpdate(update);
      } catch (err) {
        publish({ toolUpdateError: messageOf(err, '取消工具更新失败') });
      }
    },
  };
  return { actions, loadInitial, refresh: runEnvironmentCheck, applyToolUpdate };
}
