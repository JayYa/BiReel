import { type ErrorNotice, errorNoticeForCode } from './apiErrors.js';
import type { Job } from './types.js';
import {
  isInspectionStatus,
  cancelInspectionTransition,
  cancelTransition,
  deleteTransition,
  type JobCheck,
  translationKeyCheck,
  openVideoFolderTransition,
  type JobCommandFacts,
  type VideoFolderResolver,
  retryInspectionTransition,
  retryDownloadTransition,
  retryTranslationTransition,
} from './jobLifecycle.js';

interface OptimisticClientFacts {
  facts: JobCommandFacts;
  resolveLayout: VideoFolderResolver;
}

function optimisticClientFacts(job: Job, translationConfigured: boolean): OptimisticClientFacts {
  return {
    facts: {
      translationConfigured,
      downloadDir: { ok: true, path: '' },
      sourceSubtitleOnDisk: true,
      videoFolderOnDisk: true,
      videoFolderInUse: false,
    },
    resolveLayout: () => job.output,
  };
}

type JobCommand = 'cancel' | 'retryInspection' | 'retryDownload' | 'retryTranslation' | 'openVideoFolder' | 'delete';

export type JobCommandAvailability = { disabled: false } | { disabled: true; notice: ErrorNotice };

type OfferedJobCommands = Partial<Record<JobCommand, JobCommandAvailability>>;

const ENABLED: JobCommandAvailability = { disabled: false };

function missingKeyNotice(check: JobCheck | null): ErrorNotice | null {
  return check && !check.ok && check.code === 'MISSING_DEEPSEEK_API_KEY'
    ? errorNoticeForCode(check.code, check.message)
    : null;
}

export function previewStartDownload(
  job: Pick<Job, 'sourceVideo'>,
  subtitleTrackId: string | null,
  translationConfigured: boolean,
): ErrorNotice | null {
  const track = job.sourceVideo?.subtitleTracks.find((track) => track.id === subtitleTrackId) ?? null;
  return missingKeyNotice(translationKeyCheck(track, translationConfigured));
}

function retryAvailability(check: JobCheck): JobCommandAvailability | undefined {
  if (check.ok) return ENABLED;
  const notice = missingKeyNotice(check);
  return notice ? { disabled: true, notice } : undefined;
}

export function previewJobCommands(job: Job, translationConfigured: boolean): OfferedJobCommands {
  const { facts, resolveLayout } = optimisticClientFacts(job, translationConfigured);
  const offered: OfferedJobCommands = {};
  if (deleteTransition(job, facts).ok) offered.delete = ENABLED;
  if (isInspectionStatus(job.status)) {
    if (cancelInspectionTransition(job).ok) offered.cancel = ENABLED;
    if (retryInspectionTransition(job).ok) offered.retryInspection = ENABLED;
    return offered;
  }
  if (cancelTransition(job).ok) offered.cancel = ENABLED;
  const retryDownload = retryAvailability(retryDownloadTransition(job, facts, resolveLayout));
  if (retryDownload) offered.retryDownload = retryDownload;
  const retryTranslation = retryAvailability(retryTranslationTransition(job, facts));
  if (retryTranslation) offered.retryTranslation = retryTranslation;
  if (openVideoFolderTransition(job, facts).ok) offered.openVideoFolder = ENABLED;
  return offered;
}
