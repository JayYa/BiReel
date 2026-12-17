import type { Response } from 'express';
import type { DeleteJobResponse, Job, JobsListResponse } from '../../shared/types.js';
import type { DesktopShell } from '../desktopShell/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SubtitleFontFiles } from '../subtitles/index.js';
import type { VideoFolders } from '../videoFolder/index.js';
import type { YtDlp } from '../ytDlp/index.js';
import { JobLedger } from './jobLedger.js';
import { JobOrchestrator } from './jobOrchestrator.js';
import type { ConfigReader } from './jobPreconditions.js';

export interface CreateJobsOptions {
  dataDir: string;
  settingsStore: ConfigReader;
  hostPlatform: HostPlatform;
  ytDlp: YtDlp;
  videoFolders: VideoFolders;
  openFolder: DesktopShell['openFolder'];
  loadSubtitleFonts: () => Promise<SubtitleFontFiles>;
}

export interface Jobs {
  ensureLoaded(): Promise<void>;
  listJobs(): Promise<JobsListResponse>;
  getJob(id: string): Promise<Job | null>;
  createJob(rawInput: unknown): Promise<Job>;
  cancelJob(jobId: string): Promise<Job | null>;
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
  const jobLedger = new JobLedger(options.dataDir, options.hostPlatform.clock);
  const orchestrator = new JobOrchestrator({
    jobLedger,
    settingsStore: options.settingsStore,
    openFolder: options.openFolder,
    ytDlp: options.ytDlp,
    videoFolders: options.videoFolders,
    loadSubtitleFonts: options.loadSubtitleFonts,
    clock: options.hostPlatform.clock,
  });
  return {
    ensureLoaded: async () => {
      await jobLedger.ensureLoaded();
    },
    listJobs: () => jobLedger.snapshot(),
    getJob: (id) => jobLedger.getById(id),
    createJob: (rawInput) => orchestrator.createJob(rawInput),
    cancelJob: (jobId) => orchestrator.cancelJob(jobId),
    startDownload: (jobId, input) => orchestrator.startDownload(jobId, input),
    retryInspectionJob: (jobId) => orchestrator.retryInspectionJob(jobId),
    retryDownloadJob: (jobId) => orchestrator.retryDownloadJob(jobId),
    retryTranslationJob: (jobId) => orchestrator.retryTranslationJob(jobId),
    deleteJob: (jobId, deleteOptions) => orchestrator.deleteJob(jobId, deleteOptions),
    openVideoFolder: (jobId) => orchestrator.openVideoFolder(jobId),
    attachSseClient: (res) => jobLedger.attachSseClient(res),
    flush: () => jobLedger.flush(),
    shutdown: () => orchestrator.shutdown(),
  };
}
