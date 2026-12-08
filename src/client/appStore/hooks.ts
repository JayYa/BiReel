import { use, useSyncExternalStore } from 'react';
import { AppStoreContext } from './context.js';
import type { AppStore, AppStoreSnapshot } from './store.js';

export function useAppStore(): AppStore {
  const store = use(AppStoreContext);
  if (!store) throw new Error('useAppStore must be called inside an AppStoreProvider');
  return store;
}

export function useAppStoreSnapshot(): AppStoreSnapshot {
  const store = useAppStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
