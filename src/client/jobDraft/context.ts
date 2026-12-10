import { createContext } from 'react';
import type { JobDraft } from './draft.js';

export const JobDraftContext = createContext<JobDraft | null>(null);
