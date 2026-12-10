import type { ReactNode } from 'react';
import { type AppStore, useAppStore } from '../appStore/index.js';
import { useExternalStoreLifecycle } from '../externalStoreLifecycle.js';
import { SettingsDraftContext } from './context.js';
import { createSettingsDraft, type SettingsDraft } from './draft.js';

function connectSettingsDraft(appStore: AppStore): SettingsDraft {
  return createSettingsDraft({ appStore });
}

export function SettingsDraftProvider({ children }: { children: ReactNode }) {
  const appStore = useAppStore();
  const draft = useExternalStoreLifecycle(appStore, connectSettingsDraft);
  if (!draft) return null;
  return <SettingsDraftContext value={draft}>{children}</SettingsDraftContext>;
}
