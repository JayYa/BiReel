import { useMemo, type ReactNode } from 'react';
import { useApiClient } from '../apiClientContext.js';
import { useAppStore } from '../appStore/index.js';
import { useExternalStoreLifecycle } from '../externalStoreLifecycle.js';
import { SettingsDraftContext } from './context.js';
import { createSettingsDraft, type SettingsDraft, type SettingsDraftApi, type SettingsDraftStore } from './draft.js';

interface SettingsDraftDeps {
  appStore: SettingsDraftStore;
  api: SettingsDraftApi;
}

function connectSettingsDraft(deps: SettingsDraftDeps): SettingsDraft {
  const draft = createSettingsDraft(deps);
  draft.start();
  return draft;
}

export function SettingsDraftProvider({ children }: { children: ReactNode }) {
  const appStore = useAppStore();
  const api = useApiClient();
  const deps = useMemo<SettingsDraftDeps>(() => ({ appStore, api }), [appStore, api]);
  const draft = useExternalStoreLifecycle(deps, connectSettingsDraft);
  if (!draft) return null;
  return <SettingsDraftContext value={draft}>{children}</SettingsDraftContext>;
}
