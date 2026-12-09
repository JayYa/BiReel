import { use, useSyncExternalStore } from 'react';
import { SettingsDraftContext } from './context.js';
import type { SettingsDraft, SettingsDraftSnapshot } from './draft.js';

export function useSettingsDraft(): SettingsDraft {
  const draft = use(SettingsDraftContext);
  if (!draft) throw new Error('useSettingsDraft must be called inside a SettingsDraftProvider');
  return draft;
}

export function useSettingsDraftSnapshot(): SettingsDraftSnapshot {
  const draft = useSettingsDraft();
  return useSyncExternalStore(draft.subscribe, draft.getSnapshot);
}
