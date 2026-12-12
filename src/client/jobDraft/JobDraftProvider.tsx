import { useMemo, type ReactNode } from 'react';
import { useApiClient } from '../apiClientContext.js';
import { useAppStore } from '../appStore/index.js';
import { useExternalStoreLifecycle } from '../externalStoreLifecycle.js';
import { JobDraftContext } from './context.js';
import { createJobDraft, type JobDraftOptions } from './draft.js';

export function JobDraftProvider({ children }: { children: ReactNode }) {
  const appStore = useAppStore();
  const api = useApiClient();
  const deps = useMemo<JobDraftOptions>(() => ({ appStore, api }), [appStore, api]);
  const draft = useExternalStoreLifecycle(deps, createJobDraft);
  if (!draft) return null;
  return <JobDraftContext value={draft}>{children}</JobDraftContext>;
}
