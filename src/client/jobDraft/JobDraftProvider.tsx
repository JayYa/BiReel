import { useMemo, type ReactNode } from 'react';
import { useApiClient } from '../apiClientContext.js';
import { useAppStore } from '../appStore/index.js';
import { useExternalStoreLifecycle } from '../externalStoreLifecycle.js';
import { JobDraftContext } from './context.js';
import { createJobDraft, type JobDraft, type JobDraftApi, type JobDraftStore } from './draft.js';

interface JobDraftDeps {
  appStore: JobDraftStore;
  api: JobDraftApi;
}

function connectJobDraft(deps: JobDraftDeps): JobDraft {
  return createJobDraft(deps);
}

export function JobDraftProvider({ children }: { children: ReactNode }) {
  const appStore = useAppStore();
  const api = useApiClient();
  const deps = useMemo<JobDraftDeps>(() => ({ appStore, api }), [appStore, api]);
  const draft = useExternalStoreLifecycle(deps, connectJobDraft);
  if (!draft) return null;
  return <JobDraftContext value={draft}>{children}</JobDraftContext>;
}
