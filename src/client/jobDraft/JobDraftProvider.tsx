import type { ReactNode } from 'react';
import { type AppStore, useAppStore } from '../appStore/index.js';
import { useExternalStoreLifecycle } from '../externalStoreLifecycle.js';
import { JobDraftContext } from './context.js';
import { createJobDraft, type JobDraft } from './draft.js';

function connectJobDraft(appStore: AppStore): JobDraft {
  return createJobDraft({ appStore });
}

export function JobDraftProvider({ children }: { children: ReactNode }) {
  const appStore = useAppStore();
  const draft = useExternalStoreLifecycle(appStore, connectJobDraft);
  if (!draft) return null;
  return <JobDraftContext value={draft}>{children}</JobDraftContext>;
}
