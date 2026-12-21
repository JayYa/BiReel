import { useMemo, type ReactNode } from 'react';
import { useAppStore } from '../appStore/index.js';
import { useExternalStoreLifecycle } from '../externalStoreLifecycle.js';
import { SettingsDraftContext } from './context.js';
import { createSettingsDraft, type SettingsDraft, type SettingsDraftApi, type SettingsDraftOptions } from './draft.js';

function connectSettingsDraft(deps: SettingsDraftOptions): SettingsDraft {
  const draft = createSettingsDraft(deps);
  draft.start();
  return draft;
}

export function SettingsDraftProvider({ api, children }: { api: SettingsDraftApi; children: ReactNode }) {
  const appStore = useAppStore();
  const deps = useMemo<SettingsDraftOptions>(() => ({ appStore, api }), [appStore, api]);
  const draft = useExternalStoreLifecycle(deps, connectSettingsDraft);
  if (!draft) return null;
  return <SettingsDraftContext value={draft}>{children}</SettingsDraftContext>;
}
