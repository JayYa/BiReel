import { type ErrorNotice, errorNoticeForCode } from './apiErrors.js';
import type { Job } from './types.js';
import {
  cancelInspectionTransition,
  cancelTransition,
  deleteTransition,
  isInspectionStatus,
  type JobCheck,
  type JobCommandFacts,
  openVideoFolderTransition,
  retryDownloadTransition,
  retryInspectionTransition,
  retryTranslationTransition,
  translationKeyCheck,
} from './jobLifecycle.js';

type JobCommand = 'cancel' | 'retryInspection' | 'retryDownload' | 'retryTranslation' | 'openVideoFolder' | 'delete';
export type JobCommandAvailability = { disabled: false } | { disabled: true; notice: ErrorNotice };

const ENABLED: JobCommandAvailability = { disabled: false };

const missingKeyNotice = (check: JobCheck | null): ErrorNotice | null =>
  check && !check.ok && check.code === 'MISSING_DEEPSEEK_API_KEY'
    ? errorNoticeForCode(check.code, check.message)
    : null;

const retryAvailability = (check: JobCheck): JobCommandAvailability | undefined => {
  if (check.ok) return ENABLED;
  const notice = missingKeyNotice(check);
  return notice ? { disabled: true, notice } : undefined;
};

export function previewStartDownload(
  job: Pick<Job, 'sourceVideo'>,
  subtitleTrackId: string | null,
  translationConfigured: boolean,
): ErrorNotice | null {
  const track = job.sourceVideo?.subtitleTracks.find((t) => t.id === subtitleTrackId) ?? null;
  return missingKeyNotice(translationKeyCheck(track, translationConfigured));
}

export function previewJobCommands(
  job: Job,
  translationConfigured: boolean,
): Partial<Record<JobCommand, JobCommandAvailability>> {
  const facts: JobCommandFacts = {
    translationConfigured,
    downloadDir: { ok: true, path: '' },
    sourceSubtitleOnDisk: true,
    videoFolderOnDisk: true,
    videoFolderInUse: false,
  };
  const resolveLayout = () => job.output;
  const offered: Partial<Record<JobCommand, JobCommandAvailability>> = {};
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
