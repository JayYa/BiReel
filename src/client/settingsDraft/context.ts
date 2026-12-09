import { createContext } from 'react';
import type { SettingsDraft } from './draft.js';

export const SettingsDraftContext = createContext<SettingsDraft | null>(null);
