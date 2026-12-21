import type { ReactNode } from 'react';
import { AppStoreContext } from './hooks.js';
import type { AppStore } from './store.js';

export function AppStoreProvider({ store, children }: { store: AppStore; children: ReactNode }) {
  return <AppStoreContext value={store}>{children}</AppStoreContext>;
}
