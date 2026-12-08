import { createContext } from 'react';
import type { AppStore } from './store.js';

export const AppStoreContext = createContext<AppStore | null>(null);
