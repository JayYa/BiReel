import { use, useSyncExternalStore } from 'react';
import { JobDraftContext } from './context.js';
import type { JobDraft, JobDraftSnapshot } from './draft.js';

export function useJobDraft(): JobDraft {
  const draft = use(JobDraftContext);
  if (!draft) throw new Error('useJobDraft must be called inside a JobDraftProvider');
  return draft;
}

export function useJobDraftSnapshot(): JobDraftSnapshot {
  const draft = useJobDraft();
  return useSyncExternalStore(draft.subscribe, draft.getSnapshot);
}
