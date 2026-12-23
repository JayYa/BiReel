import crypto from 'node:crypto';
import type { Response } from 'express';
import type {
  DeepSeekConfig,
  DeleteJobResponse,
  DownloadSelection,
  Job,
  JobsListResponse,
  SourceVideo,
} from '../../shared/types.js';
import { isRecord } from '../../shared/guards.js';
import {
  enqueueExportTransition,
  beginExportTransition,
  exportOutcomeTransition,
  exportProgressTransition,
  type ExportOutcome,
} from '../../shared/exportLifecycle.js';
import {
  beginInspectionTransition,
  cancelInspectionTransition,
  cancelTransition,
  inspectedVideo,
  inspectionOutcomeTransition,
  retryInspectionTransition,
  submitInspection,
  type InspectionOutcome,
  type JobCommandRejection,
} from '../../shared/jobLifecycle.js';
import { isoNow } from '../clock.js';
import type { DesktopShell } from '../desktopShell/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import { normalizeYouTubeUrl } from '../sourceVideo.js';
import { renderChineseAss, type DeepSeekPort, type SubtitleFontFiles } from '../subtitles/index.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { YtDlpError, type YtDlp } from '../ytDlp/index.js';
import { downloadStageDefinition } from './downloadStage.js';
import { JobLifecycleError, JobNotFoundError, JobValidationError } from './jobErrors.js';
import { JobLedger, type JobLedgerWrite } from './jobLedger.js';
import { createJobPreconditions, type ConfigReader, type GatheredTransition } from './jobPreconditions.js';
import { burnBilingual } from '../ffmpegExport.js';
import { createStage } from './stage.js';
import { translationStageDefinition } from './translationStage.js';

export interface CreateJobsOptions {
  dataDir: string;
  settingsStore: ConfigReader;
  hostPlatform: HostPlatform;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  openFolder: DesktopShell['openFolder'];
  createDeepSeekPort: (config: DeepSeekConfig) => DeepSeekPort;
  loadSubtitleFonts: () => Promise<SubtitleFontFiles>;
}

export type CancelJobResult = { kind: 'cancelled'; job: Job } | { kind: 'removed' };

export interface Jobs {
  ensureLoaded(): Promise<void>;
  listJobs(): Promise<JobsListResponse>;
  getJob(id: string): Promise<Job | null>;
  createJob(rawInput: unknown): Promise<Job>;
  cancelJob(jobId: string): Promise<CancelJobResult>;
  startDownload(jobId: string, input: unknown): Promise<Job>;
  retryInspectionJob(jobId: string): Promise<Job>;
  retryDownloadJob(jobId: string): Promise<Job>;
  exportJob(jobId: string, input: unknown): Promise<Job>;
  retryTranslationJob(jobId: string): Promise<Job>;
  deleteJob(jobId: string, options: { deleteFiles: boolean }): Promise<DeleteJobResponse>;
  openVideoFolder(jobId: string): Promise<string>;
  attachSseClient(res: Response): Promise<void>;
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export function createJobs(options: CreateJobsOptions): Jobs {
  const {
    settingsStore,
    ytDlp,
    videoFolders,
    openFolder,
    createDeepSeekPort,
    loadSubtitleFonts,
    hostPlatform: { clock },
  } = options;
  const jobLedger = new JobLedger(options.dataDir, clock);
  const preconditions = createJobPreconditions({ settingsStore, videoFolders, jobs: jobLedger });
  const cancelling = new Map<string, number>();
  const inspectionStops = new Map<string, Promise<void>>();
  const heldHandOffs = new Set<string>();

  const inspectionStage = createStage<void, never, InspectionOutcome>(
    {
      name: '解析',
      concurrency: 3,
      runningStatus: 'inspecting',
      begin: async () => beginInspectionTransition,
      transitions: { progress: null, settle: inspectionOutcomeTransition },
      work: async (job, { signal }) => ({
        video: await ytDlp.inspect(job.originalUrl ?? job.canonicalUrl, { signal }),
      }),
      failureOutcome: (err) => ({
        errorMessage: err instanceof Error ? err.message : String(err),
        failure: err instanceof YtDlpError ? err.failure : undefined,
      }),
      onCancelled: async () => {},
    },
    { jobLedger, clock, onSettled: () => {} },
  );
  const exportStage = createStage<void, NonNullable<Job['exportProgress']>, ExportOutcome>(
    {
      name: '导出',
      concurrency: 1,
      runningStatus: 'exporting',
      begin: async () => beginExportTransition,
      transitions: { progress: exportProgressTransition, settle: exportOutcomeTransition },
      work: async (job, handle) => {
        const burn = async (assPath: string | null) => ({
          exportVideoPath: await burnBilingual(
            options.hostPlatform,
            (await settingsStore.getConfig()).binaries.ffmpegPath,
            job,
            handle.signal,
            (progress) => handle.progress(progress),
            assPath,
          ),
        });
        const { chineseSubtitlePath, bilingualSubtitlePath } = job.output;
        if (!chineseSubtitlePath) return burn(bilingualSubtitlePath);
        const folder = videoFolders.at(job.output);
        const srt = await folder.readChineseSubtitle(chineseSubtitlePath, handle.signal);
        const content = await renderChineseAss(srt, {
          fonts: await loadSubtitleFonts(),
          title: job.title,
          orientation: job.orientation,
        });
        handle.signal.throwIfAborted();
        return folder.withTemporaryAss(content, handle.signal, burn);
      },
      failureOutcome: (err) => ({ errorMessage: '导出失败：' + (err instanceof Error ? err.message : String(err)) }),
      onCancelled: async () => {},
    },
    { jobLedger, clock, onSettled: () => {} },
  );
  const translationStage = createStage(
    translationStageDefinition({
      settingsStore,
      preconditions,
      clock,
      videoFolders,
      createDeepSeekPort,
      loadSubtitleFonts,
    }),
    { jobLedger, clock, onSettled: () => {} },
  );
  const downloadStage = createStage(downloadStageDefinition({ preconditions, ytDlp, videoFolders, clock }), {
    jobLedger,
    clock,
    onSettled: (settled) => {
      if (settled.status !== 'queued_translation') {
        return;
      }
      if (cancelling.has(settled.id)) {
        heldHandOffs.add(settled.id);
        return;
      }
      translationStage.enqueue(settled.id);
    },
  });

  async function requireJob(jobId: string): Promise<Job> {
    const job = await jobLedger.getById(jobId);
    if (!job) throw new JobNotFoundError();
    return job;
  }

  async function submit(
    jobId: string,
    gather: (job: Job) => Promise<GatheredTransition>,
    enqueue: (id: string) => void,
  ): Promise<Job> {
    const transition = await gather(await requireJob(jobId));
    const job = appliedJob(await jobLedger.transition(jobId, transition));
    enqueue(job.id);
    return job;
  }

  async function decide(jobId: string, transition: GatheredTransition): Promise<Job> {
    const decided = transition(await requireJob(jobId));
    if (!decided.ok) throw new JobLifecycleError(decided);
    return decided.job;
  }

  return {
    ensureLoaded: async () => {
      await jobLedger.ensureLoaded();
    },
    listJobs: () => jobLedger.snapshot(),
    getJob: (id) => jobLedger.getById(id),
    attachSseClient: (res) => jobLedger.attachSseClient(res),
    flush: () => jobLedger.flush(),

    async createJob(rawInput) {
      const url = normalizeYouTubeUrl(isRecord(rawInput) && typeof rawInput.url === 'string' ? rawInput.url : '');
      const result = await jobLedger.create((jobs) =>
        submitInspection(
          jobs.filter((job) => !inspectionStops.has(job.id)),
          crypto.randomUUID(),
          isoNow(clock),
          url,
        ),
      );
      if (result.kind === 'existing') return result.job;
      const job = appliedJob(result);
      inspectionStage.enqueue(job.id);
      return job;
    },
    async cancelJob(jobId) {
      const current = await requireJob(jobId);
      if (cancelInspectionTransition(current).ok) {
        const stop = inspectionStops.get(jobId) ?? inspectionStage.cancel(jobId);
        inspectionStops.set(jobId, stop);
        try {
          await stop;
          appliedJob(await jobLedger.remove(jobId, cancelInspectionTransition));
          return { kind: 'removed' };
        } finally {
          inspectionStops.delete(jobId);
        }
      }
      const precheck = cancelTransition(current);
      if (!precheck.ok) {
        throw new JobLifecycleError(precheck);
      }
      cancelling.set(jobId, (cancelling.get(jobId) ?? 0) + 1);
      let written: JobLedgerWrite<JobCommandRejection> | null = null;
      try {
        if (current.status === 'queued_export' || current.status === 'exporting') await exportStage.cancel(jobId);
        else await Promise.all([downloadStage.cancel(jobId), translationStage.cancel(jobId)]);
        written = await jobLedger.transition(jobId, cancelTransition);
        return { kind: 'cancelled', job: appliedJob(written) };
      } finally {
        const remaining = (cancelling.get(jobId) ?? 1) - 1;
        if (remaining > 0) {
          cancelling.set(jobId, remaining);
        } else {
          cancelling.delete(jobId);
          if (heldHandOffs.delete(jobId) && written?.kind !== 'applied') {
            translationStage.enqueue(jobId);
          }
        }
      }
    },
    startDownload(jobId, input) {
      return submit(
        jobId,
        (job) => {
          const inspected = inspectedVideo(job);
          if (!inspected.ok) throw new JobLifecycleError(inspected);
          return preconditions.startDownload(job, validateStartDownload(inspected.video, input));
        },
        (id) => downloadStage.enqueue(id, { mayUseInspectionSnapshot: true }),
      );
    },
    async retryInspectionJob(jobId) {
      const job = appliedJob(await jobLedger.transition(jobId, retryInspectionTransition));
      inspectionStage.enqueue(job.id);
      return job;
    },
    retryDownloadJob: (jobId) =>
      submit(
        jobId,
        (job) => preconditions.retryDownload(job),
        (id) => downloadStage.enqueue(id, { mayUseInspectionSnapshot: false }),
      ),
    async exportJob(jobId, input) {
      const revision = isRecord(input) ? input.revision : undefined;
      const job = appliedJob(
        await jobLedger.transition(jobId, (current) => enqueueExportTransition(current, revision)),
      );
      exportStage.enqueue(jobId);
      return job;
    },
    retryTranslationJob: (jobId) =>
      submit(
        jobId,
        (job) => preconditions.retryTranslation(job),
        (id) => translationStage.enqueue(id),
      ),

    async deleteJob(jobId, deleteOptions) {
      const gathered = await preconditions.deleteJob(await requireJob(jobId), deleteOptions);
      let deletedFiles = false;
      if (gathered.deleteFiles) {
        const deleting = await decide(jobId, gathered.transition);
        deletedFiles = await videoFolders
          .at(deleting.output)
          .remove({ defaultDownloadDir: gathered.defaultDownloadDir, videoId: deleting.videoId });
      }
      appliedJob(await jobLedger.remove(jobId, gathered.transition));
      return { ok: true, jobId, deletedFiles };
    },
    async openVideoFolder(jobId) {
      const transition = await preconditions.openVideoFolder(await requireJob(jobId));
      const opened = await decide(jobId, transition);
      const folderPath = opened.output.videoFolder;
      await openFolder(folderPath);
      return folderPath;
    },
    async shutdown() {
      await Promise.all([
        inspectionStage.shutdown(),
        downloadStage.shutdown(),
        translationStage.shutdown(),
        exportStage.shutdown(),
      ]);
      await jobLedger.close();
    },
  };
}

function appliedJob(written: JobLedgerWrite<JobCommandRejection>): Job {
  if (written.kind === 'not_found') {
    throw new JobNotFoundError();
  }
  if (written.kind === 'rejected') {
    throw new JobLifecycleError(written.rejection);
  }
  return written.job;
}

function validateStartDownload(video: SourceVideo, input: unknown): DownloadSelection {
  if (
    !isRecord(input) ||
    typeof input.qualityHeight !== 'number' ||
    !video.qualities.some((q) => q.height === input.qualityHeight)
  ) {
    throw new JobValidationError('请选择解析结果中的视频清晰度。', 'JOB_VALIDATION_ERROR');
  }
  const subtitleTrack =
    input.subtitleTrackId === null ? null : video.subtitleTracks.find((t) => t.id === input.subtitleTrackId);
  if (subtitleTrack === undefined)
    throw new JobValidationError('请选择解析结果中的字幕轨道。', 'INVALID_SUBTITLE_TRACK');
  return { qualityHeight: input.qualityHeight, subtitleTrack };
}
