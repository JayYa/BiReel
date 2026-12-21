import { createContext, use, useSyncExternalStore } from 'react';
import type { SettingsDraft, SettingsDraftSnapshot } from './draft.js';

export const SettingsDraftContext = createContext<SettingsDraft | null>(null);

export function useSettingsDraft(): SettingsDraft {
  const draft = use(SettingsDraftContext);
  if (!draft) throw new Error('useSettingsDraft must be called inside a SettingsDraftProvider');
  return draft;
}

export function useSettingsDraftSnapshot(): SettingsDraftSnapshot {
  const draft = useSettingsDraft();
  return useSyncExternalStore(draft.subscribe, draft.getSnapshot);
}
