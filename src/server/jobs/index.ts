import type { Response } from 'express';
import type { DeleteJobResponse, Job, JobsListResponse } from '../../shared/types.js';
import type { DesktopShell } from '../desktopShell.js';
import type { HostPlatform } from '../hostPlatform.js';
import type { SettingsStore } from '../settings/index.js';
import type { SubtitleFontFiles } from '../subtitles/index.js';
import type { VideoFolders } from '../videoFolder/index.js';
import type { YtDlp } from '../ytDlp/index.js';
import { JobLedger } from './jobLedger.js';
import { JobOrchestrator } from './jobOrchestrator.js';

export interface CreateJobsOptions {
  dataDir: string;
  settingsStore: Pick<SettingsStore, 'getConfig'>;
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
  cancelJob(jobId: string): Promise<Job>;
  retryDownloadJob(jobId: string): Promise<Job>;
  retryTranslationJob(jobId: string): Promise<Job>;
  deleteJob(jobId: string, options?: { deleteFiles?: boolean }): Promise<DeleteJobResponse>;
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
    hostPlatform: options.hostPlatform,
  });
  return {
    ensureLoaded: async () => {
      await jobLedger.ensureLoaded();
    },
    listJobs: () => orchestrator.listJobs(),
    getJob: (id) => orchestrator.getJob(id),
    createJob: (rawInput) => orchestrator.createJob(rawInput),
    cancelJob: (jobId) => orchestrator.cancelJob(jobId),
    retryDownloadJob: (jobId) => orchestrator.retryDownloadJob(jobId),
    retryTranslationJob: (jobId) => orchestrator.retryTranslationJob(jobId),
    deleteJob: (jobId, deleteOptions) => orchestrator.deleteJob(jobId, deleteOptions),
    openVideoFolder: (jobId) => orchestrator.openVideoFolder(jobId),
    attachSseClient: (res) => orchestrator.attachSseClient(res),
    flush: () => jobLedger.flush(),
    shutdown: () => orchestrator.shutdown(),
  };
}
