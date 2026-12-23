import { type ErrorNotice, errorNoticeForCode } from './apiErrors.js';
import type { Job, JobOutputFiles, SourceVideo } from './types.js';
import {
  type JobCommandFacts,
  type JobCommandRejection,
  type JobCheck,
  type DeleteFacts,
  isInspectionStatus,
  emptyDownloadProgress,
  emptyJobOutput,
  retryInspectionTransition,
  translationKeyCheck,
  deleteTransition,
  cancelInspectionTransition,
  cancelTransition,
  retryDownloadTransition,
  retryTranslationTransition,
  openVideoFolderTransition,
  enqueueExportTransition,
  beginDownloadTransition,
  isActiveJob,
} from './jobLifecycle/transitions.js';

export * from './jobLifecycle/transitions.js';

export function inspectionForVideo(jobs: readonly Job[], videoId: string): Job | undefined {
  const matches = jobs.filter((job) => job.videoId === videoId && isInspectionStatus(job.status));
  return matches.find((job) => job.status !== 'inspection_failed') ?? matches[0];
}

export type InspectionDecision =
  | { kind: 'create' | 'existing' | 'retry'; job: Job }
  | { kind: 'rejected'; rejection: JobCommandRejection };

export function submitInspection(
  jobs: readonly Job[],
  id: string,
  now: string,
  url: Pick<SourceVideo, 'videoId' | 'canonicalUrl' | 'originalUrl'>,
): InspectionDecision {
  const existing = inspectionForVideo(jobs, url.videoId);
  if (!existing) {
    return {
      kind: 'create',
      job: {
        id,
        videoId: url.videoId,
        canonicalUrl: url.canonicalUrl,
        originalUrl: url.originalUrl,
        title: url.videoId,
        channel: null,
        thumbnailUrl: null,
        durationSeconds: null,
        durationText: '未知时长',
        qualityHeight: 0,
        qualityLabel: '',
        orientation: 'landscape',
        subtitleTrack: null,
        status: 'queued_inspection',
        downloadProgress: emptyDownloadProgress(),
        translationProgress: null,
        exportProgress: null,
        output: emptyJobOutput({ videoFolder: '', baseFileName: '' }),
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        revision: 0,
      },
    };
  }
  if (existing.status !== 'inspection_failed') return { kind: 'existing', job: existing };
  const retry = retryInspectionTransition(existing);
  return retry.ok
    ? { kind: 'retry', job: { ...retry.job, originalUrl: url.originalUrl } }
    : { kind: 'rejected', rejection: retry };
}

function invalidateExport(job: Job): Job {
  return { ...job, output: { ...job.output, exportVideoPath: null } };
}

function previewExport(job: Job) {
  return enqueueExportTransition(job, {
    sourceOnDisk: true,
    subtitleOnDisk: true,
    ffmpegAvailable: true,
    assFilter: true,
  }).ok;
}

type SameFolder = (a: string, b: string) => boolean;
function otherJobsInFolders(
  jobs: readonly Job[],
  id: string,
  folders: readonly JobOutputFiles[],
  sameFolder: SameFolder,
) {
  return jobs.filter(
    (job) =>
      job.id !== id &&
      job.output.videoFolder.trim() &&
      folders.some((folder) => folder.videoFolder.trim() && sameFolder(folder.videoFolder, job.output.videoFolder)),
  );
}

export type VideoFolderDecision =
  | JobCommandRejection
  | { ok: true; job: Job; invalidatedJobs: Job[]; foldersWithStaleExports: JobOutputFiles[] };
export function coordinateVideoFolders(
  jobs: readonly Job[],
  current: Job,
  next: Job,
  sameFolder: SameFolder,
): VideoFolderDecision {
  const changedFolder =
    !!current.output.videoFolder && !sameFolder(current.output.videoFolder, next.output.videoFolder);
  const relocated = next.status === 'downloading' && changedFolder;
  const startsWork =
    next.status !== current.status &&
    (next.status === 'queued_download' ||
      next.status === 'queued_export' ||
      (next.status === 'queued_translation' && current.status !== 'downloading'));
  const invalidatedJobs: Job[] = [];
  const foldersWithStaleExports: JobOutputFiles[] = [];
  if (startsWork || relocated) {
    const folders = [next.output];
    if (changedFolder && !relocated) folders.push(current.output);
    const others = otherJobsInFolders(jobs, current.id, folders, sameFolder);
    if (others.some(isActiveJob)) {
      const message = '同一视频文件夹中有任务正在进行，请稍后重试。';

      if (relocated) {
        const failure = beginDownloadTransition(current, { unavailable: message }, () => current.output);
        if (failure.ok) return { ...failure, invalidatedJobs, foldersWithStaleExports };
      }
      return { ok: false, code: 'JOB_IS_ACTIVE', message };
    }
    if (next.status !== 'queued_export') {
      foldersWithStaleExports.push(...folders);
      for (const other of others) if (other.output.exportVideoPath) invalidatedJobs.push(invalidateExport(other));
    }
  }
  return { ok: true, job: next, invalidatedJobs, foldersWithStaleExports };
}

export function videoFolderDeletionFacts(jobs: readonly Job[], job: Job, sameFolder: SameFolder): DeleteFacts {
  return { videoFolderInUse: otherJobsInFolders(jobs, job.id, [job.output], sameFolder).some(isActiveJob) };
}

type JobCommand =
  | 'export'
  | 'cancel'
  | 'retryInspection'
  | 'retryDownload'
  | 'retryTranslation'
  | 'openVideoFolder'
  | 'delete';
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
  if (previewExport(job)) offered.export = ENABLED;
  const retryDownload = retryAvailability(retryDownloadTransition(job, facts, resolveLayout));
  if (retryDownload) offered.retryDownload = retryDownload;
  const retryTranslation = retryAvailability(retryTranslationTransition(job, facts));
  if (retryTranslation) offered.retryTranslation = retryTranslation;
  if (openVideoFolderTransition(job, facts).ok) offered.openVideoFolder = ENABLED;
  return offered;
}
