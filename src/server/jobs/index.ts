import crypto from 'node:crypto';
import type { ToolExecutionGate } from '../toolExecutionGate.js';
import type { JobSseEvent } from '../../shared/types.js';
import type {
  DeepSeekConfig,
  DeleteJobResponse,
  DownloadSelection,
  Job,
  JobStatus,
  JobsListResponse,
  SourceVideo,
} from '../../shared/types.js';
import { CodedError } from '../codedError.js';
import { isRecord } from '../../shared/guards.js';
import {
  inspectionForVideo,
  emptyDownloadProgress,
  emptyJobOutput,
  beginInspectionTransition,
  cancelInspectionTransition,
  cancelTransition,
  inspectedVideo,
  inspectionOutcomeTransition,
  retryInspectionTransition,
  type InspectionOutcome,
  type JobCommandRejection,
} from '../../shared/jobLifecycle.js';
import { isoNow } from '../clock.js';
import type { DesktopShell } from '../desktopShell/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import { normalizeYouTubeUrl } from '../sourceVideo.js';
import { type DeepSeekPort, type SubtitleFontFiles } from '../subtitles/index.js';
import type { VideoFolders } from '../videoFolder/index.js';
import { YtDlpError, type YtDlp } from '../ytDlp/index.js';
import { downloadStageDefinition } from './downloadStage.js';
import { JobLifecycleError, JobNotFoundError, JobValidationError } from './jobErrors.js';
import { JobLedger, type JobLedgerWrite, type InspectionDecision } from './jobLedger.js';
import { createJobPreconditions, type ConfigReader, type GatheredTransition } from './jobPreconditions.js';
import { exportStageDefinition } from './exportStage.js';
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
  toolGate: ToolExecutionGate;
}

class ToolUpdateInProgressError extends CodedError<'TOOL_UPDATE_IN_PROGRESS'> {
  constructor() {
    super('TOOL_UPDATE_IN_PROGRESS', '工具正在更新中，请等待更新完成后再启动任务。');
  }
}

const ACTIVE_TOOL_STAGE_STATUSES = new Set<JobStatus>([
  'queued_inspection',
  'inspecting',
  'queued_download',
  'downloading',
  'queued_export',
  'exporting',
]);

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
  currentSnapshot(): JobsListResponse;
  subscribe(listener: (event: JobSseEvent) => void): () => void;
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
    toolGate,
    hostPlatform: { clock },
  } = options;

  async function withTools(work: () => Promise<Job>) {
    const release = toolGate.trySubmit();
    if (!release) throw new ToolUpdateInProgressError();
    try {
      return await work();
    } finally {
      release();
    }
  }
  const jobLedger = new JobLedger(options.dataDir, clock, videoFolders);
  toolGate.registerStages(async () =>
    (await jobLedger.list()).some((job) => ACTIVE_TOOL_STAGE_STATUSES.has(job.status)),
  );
  const preconditions = createJobPreconditions({
    hostPlatform: options.hostPlatform,
    settingsStore,
    videoFolders,
    jobs: jobLedger,
  });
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
        errorMessage: Error.isError(err) ? err.message : String(err),
        failure: err instanceof YtDlpError ? err.failure : undefined,
      }),
      onCancelled: async () => {},
    },
    { jobLedger, clock, onSettled: () => {} },
  );
  const exportStage = createStage(exportStageDefinition(options, preconditions), {
    jobLedger,
    clock,
    onSettled: () => {},
  });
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
    options: { requiresTools?: boolean } = {},
  ): Promise<Job> {
    const commit = async () => {
      const transition = await gather(await requireJob(jobId));

      const job = appliedJob(await jobLedger.transition(jobId, transition));
      enqueue(job.id);
      return job;
    };
    return options.requiresTools ? withTools(commit) : commit();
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
    currentSnapshot: () => jobLedger.currentSnapshot(),
    subscribe: (listener) => jobLedger.subscribe(listener),
    flush: () => jobLedger.flush(),

    async createJob(rawInput) {
      return withTools(async () => {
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
      });
    },
    async cancelJob(jobId) {
      const current = await requireJob(jobId);
      if (cancelInspectionTransition(current).ok) {
        const stop = inspectionStops.getOrInsertComputed(jobId, () => inspectionStage.cancel(jobId));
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
    async startDownload(jobId, input) {
      return submit(
        jobId,
        (job) => {
          const inspected = inspectedVideo(job);
          if (!inspected.ok) throw new JobLifecycleError(inspected);
          return preconditions.startDownload(job, validateStartDownload(inspected.video, input));
        },
        (id) => downloadStage.enqueue(id, { mayUseInspectionSnapshot: true }),
        { requiresTools: true },
      );
    },
    async retryInspectionJob(jobId) {
      return withTools(async () => {
        const job = appliedJob(await jobLedger.transition(jobId, retryInspectionTransition));
        inspectionStage.enqueue(job.id);
        return job;
      });
    },
    async retryDownloadJob(jobId) {
      return submit(
        jobId,
        (job) => preconditions.retryDownload(job),
        (id) => downloadStage.enqueue(id, { mayUseInspectionSnapshot: false }),
        { requiresTools: true },
      );
    },
    async exportJob(jobId, input) {
      const revision = isRecord(input) ? input.revision : undefined;
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
        throw new JobValidationError('请提供有效的任务版本。', 'JOB_VALIDATION_ERROR');

      return submit(
        jobId,
        (job) => preconditions.exportJob(job, revision),
        (id) => exportStage.enqueue(id),
        { requiresTools: true },
      );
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
      await jobLedger.flush();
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

function submitInspection(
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
