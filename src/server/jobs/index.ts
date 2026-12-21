import type { Response } from 'express';
import type { DeleteJobResponse, DownloadSelection, Job, JobsListResponse, SourceVideo } from '../../shared/types.js';
import type { DesktopShell } from '../desktopShell/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SubtitleFontFiles } from '../subtitles/index.js';
import type { VideoFolders } from '../videoFolder/index.js';
import type { YtDlp } from '../ytDlp/index.js';
import { isRecord } from '../../shared/guards.js';
import { inspectedVideo, retryInspectionTransition, type JobCommandRejection } from '../../shared/jobLifecycle.js';
import { normalizeYouTubeUrl } from '../sourceVideo.js';
import { JobLedger, type JobLedgerWrite } from './jobLedger.js';
import { createJobPreconditions, type ConfigReader, type GatheredTransition } from './jobPreconditions.js';
import { JobLifecycleError, JobNotFoundError, JobValidationError } from './jobErrors.js';
import { createJobPipeline } from './stage/index.js';

export interface CreateJobsOptions {
  dataDir: string;
  settingsStore: ConfigReader;
  hostPlatform: HostPlatform;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  openFolder: DesktopShell['openFolder'];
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
    videoFolders,
    openFolder,
    hostPlatform: { clock },
  } = options;
  const jobLedger = new JobLedger(options.dataDir, clock);
  const preconditions = createJobPreconditions({ settingsStore, videoFolders, jobs: jobLedger });
  const jobPipeline = createJobPipeline({
    jobLedger,
    settingsStore,
    preconditions,
    videoFolders,
    clock,
    ytDlp: options.ytDlp,
    loadSubtitleFonts: options.loadSubtitleFonts,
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
      const result = await jobPipeline.submitInspection(url);
      return result.kind === 'existing' ? result.job : appliedJob(result);
    },
    async cancelJob(jobId) {
      const result = await jobPipeline.cancel(jobId);
      return result.kind === 'removed' ? result : { kind: 'cancelled', job: appliedJob(result) };
    },
    startDownload(jobId, input) {
      return submit(
        jobId,
        (job) => {
          const inspected = inspectedVideo(job);
          if (!inspected.ok) throw new JobLifecycleError(inspected);
          return preconditions.startDownload(job, validateStartDownload(inspected.video, input));
        },
        (id) => jobPipeline.enqueueDownload(id, { mayUseInspectionSnapshot: true }),
      );
    },
    async retryInspectionJob(jobId) {
      const job = appliedJob(await jobLedger.transition(jobId, retryInspectionTransition));
      jobPipeline.enqueueInspection(job.id);
      return job;
    },
    retryDownloadJob: (jobId) =>
      submit(
        jobId,
        (job) => preconditions.retryDownload(job),
        (id) => jobPipeline.enqueueDownload(id, { mayUseInspectionSnapshot: false }),
      ),
    retryTranslationJob: (jobId) =>
      submit(
        jobId,
        (job) => preconditions.retryTranslation(job),
        (id) => jobPipeline.enqueueTranslation(id),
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
      await jobPipeline.shutdown();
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
