import {
  cancelTransition,
  deleteTransition,
  type JobCheck,
  type JobLifecycleErrorCode,
  openVideoFolderTransition,
  optimisticClientFacts,
  retryDownloadTransition,
  retryTranslationTransition,
} from '../shared/jobLifecycle.js';
import type { Job, PublicSettings } from '../shared/types.js';

const JOB_COMMANDS = ['cancel', 'retryDownload', 'retryTranslation', 'openVideoFolder', 'delete'] as const;

export type JobCommand = (typeof JOB_COMMANDS)[number];

export interface JobCommandDisabledReason {
  code: JobLifecycleErrorCode;
  message: string;
}

export type JobCommandAvailability = { disabled: false } | { disabled: true; reason: JobCommandDisabledReason };

export type OfferedJobCommands = Partial<Record<JobCommand, JobCommandAvailability>>;

export function isTranslationConfigured(settings: PublicSettings | null): boolean {
  return settings?.deepseek.hasApiKey ?? true;
}

const ENABLED: JobCommandAvailability = { disabled: false };

function offeredWhenAllowed(check: JobCheck): JobCommandAvailability | undefined {
  return check.ok ? ENABLED : undefined;
}

function offeredUnlessBlockedByMoreThanMissingKey(check: JobCheck): JobCommandAvailability | undefined {
  if (check.ok) return ENABLED;
  if (check.code === 'MISSING_DEEPSEEK_API_KEY') {
    return { disabled: true, reason: { code: check.code, message: check.message } };
  }
  return undefined;
}

export function offeredJobCommands(job: Job, translationConfigured: boolean): OfferedJobCommands {
  const { facts, resolveLayout } = optimisticClientFacts(job, translationConfigured);
  const availability: Record<JobCommand, JobCommandAvailability | undefined> = {
    cancel: offeredWhenAllowed(cancelTransition(job)),
    retryDownload: offeredUnlessBlockedByMoreThanMissingKey(retryDownloadTransition(job, facts, resolveLayout)),
    retryTranslation: offeredUnlessBlockedByMoreThanMissingKey(retryTranslationTransition(job, facts)),
    openVideoFolder: offeredWhenAllowed(openVideoFolderTransition(job, facts)),
    delete: offeredWhenAllowed(deleteTransition(job, facts)),
  };
  const offered: OfferedJobCommands = {};
  for (const command of JOB_COMMANDS) {
    const value = availability[command];
    if (value) offered[command] = value;
  }
  return offered;
}
