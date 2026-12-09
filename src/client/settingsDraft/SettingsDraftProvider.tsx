import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { type AppStore, useAppStore } from '../appStore/index.js';
import { SettingsDraftContext } from './context.js';
import { createSettingsDraft, type SettingsDraft } from './draft.js';

interface ActiveDraft {
  appStore: AppStore;
  draft: SettingsDraft;
}

function createDraftHolder() {
  const listeners = new Set<() => void>();
  let current: ActiveDraft | null = null;
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: (appStore: AppStore): (() => void) => {
      const draft = createSettingsDraft({ appStore });
      current = { appStore, draft };
      for (const listener of listeners) listener();
      return () => draft.dispose();
    },
  };
}

export function SettingsDraftProvider({ children }: { children: ReactNode }) {
  const appStore = useAppStore();
  const [holder] = useState(createDraftHolder);
  useEffect(() => holder.connect(appStore), [holder, appStore]);
  const active = useSyncExternalStore(holder.subscribe, holder.getSnapshot);
  if (active?.appStore !== appStore) return null;
  return <SettingsDraftContext value={active.draft}>{children}</SettingsDraftContext>;
}
