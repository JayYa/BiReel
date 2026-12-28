import {
  beginDownloadTransition,
  beginExportTransition,
  canEnqueueExport,
  beginTranslationTransition,
  deleteTransition,
  enqueueExportTransition,
  exportSubtitle,
  type ExportFacts,
  isInspectionStatus,
  openVideoFolderTransition,
  startDownloadTransition,
  retryDownloadTransition,
  retryTranslationTransition,
  type BeginDownloadFacts,
  type BeginTranslationFacts,
  type DownloadFacts,
  type FactsUnavailable,
  type JobCommandRejection,
  type JobTransition,
  type StageTransition,
} from '../../shared/jobLifecycle.js';
import type { DownloadSelection, Job } from '../../shared/types.js';

import { hasAssFilter, probeFfmpeg } from '../environmentCheck/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import { isTranslationConfigured, type Settings } from '../settings/index.js';
import type { VideoFolders } from '../videoFolder/index.js';

export type ConfigReader = Pick<Settings, 'getConfig'>;

export type GatheredTransition = (current: Job) => JobTransition;

export type GatheredStageTransition = (current: Job) => StageTransition | JobChangedRejection;

export interface JobPreconditionsOptions {
  hostPlatform: HostPlatform;
  settingsStore: ConfigReader;
  videoFolders: VideoFolders;
  jobs: { isVideoFolderInUse(job: Job): Promise<boolean> };
}

export type GatheredDeletion =
  | { deleteFiles: false; transition: GatheredTransition }
  | { deleteFiles: true; transition: GatheredTransition; defaultDownloadDir: string };

export interface JobPreconditions {
  beginExport(job: Job): Promise<GatheredStageTransition>;
  exportJob(job: Job, revision: number): Promise<GatheredTransition>;
  startDownload(job: Job, selection: DownloadSelection): Promise<GatheredTransition>;
  retryDownload(job: Job): Promise<GatheredTransition>;
  beginDownload(job: Job): Promise<GatheredStageTransition>;
  beginTranslation(job: Job): Promise<GatheredStageTransition>;
  retryTranslation(job: Job): Promise<GatheredTransition>;
  openVideoFolder(job: Job): Promise<GatheredTransition>;
  deleteJob(job: Job, options: { deleteFiles: boolean }): Promise<GatheredDeletion>;
}

export function createJobPreconditions(options: JobPreconditionsOptions): JobPreconditions {
  const { settingsStore, videoFolders, jobs, hostPlatform } = options;

  const gatherDownloadFacts = async (): Promise<DownloadFacts> => {
    const config = await settingsStore.getConfig();
    return {
      translationConfigured: isTranslationConfigured(config),
      downloadDir: await videoFolders.prepareDownloadRoot(config.defaultDownloadDir),
    };
  };

  const gatherBeginTranslationFacts = async (job: Job): Promise<BeginTranslationFacts> => {
    const config = await settingsStore.getConfig();
    return {
      translationConfigured: isTranslationConfigured(config),
      sourceSubtitleOnDisk: await videoFolders.at(job.output, job.videoId).hasSourceSubtitle(),
    };
  };

  const unavailableInputs: ExportFacts = {
    sourceOnDisk: false,
    subtitleOnDisk: false,
    ffmpegAvailable: false,
    assFilter: false,
  };
  async function gatherExportFacts(job: Job): Promise<ExportFacts> {
    const inputs = await videoFolders
      .at(job.output, job.videoId)
      .checkExportInputs(job.output.videoFilePath, exportSubtitle(job));
    if (!inputs.sourceOnDisk || (job.subtitleTrack && !inputs.subtitleOnDisk))
      return { ...unavailableInputs, ...inputs };
    const config = await settingsStore.getConfig();
    const ffmpeg = await probeFfmpeg(hostPlatform, config.binaries.ffmpegPath);
    return {
      ...inputs,
      ffmpegAvailable: ffmpeg.available,
      assFilter: ffmpeg.available && !!job.subtitleTrack && (await hasAssFilter(hostPlatform, ffmpeg.resolvedPath)),
    };
  }
  return {
    beginExport: async (job) => {
      const facts = await gatherExportFacts(job).catch(factsUnavailable);
      return unlessJobChanged(job, (current) => beginExportTransition(current, facts));
    },
    exportJob: async (job, revision) => {
      if (job.revision !== revision) return () => JOB_CHANGED;
      const facts = canEnqueueExport(job) ? await gatherExportFacts(job) : unavailableInputs;
      return unlessJobChanged(job, (current) => enqueueExportTransition(current, facts));
    },
    startDownload: async (job, selection) => {
      const facts = await gatherDownloadFacts();
      return unlessJobChanged(job, (current) =>
        startDownloadTransition(current, selection, facts, (dir) => videoFolders.locate(dir, current)),
      );
    },
    retryDownload: async (job) => {
      const facts = await gatherDownloadFacts();
      return unlessJobChanged(job, (current) =>
        retryDownloadTransition(current, facts, (downloadDir) => videoFolders.locate(downloadDir, current)),
      );
    },
    beginDownload: async (job) => {
      const facts: BeginDownloadFacts | FactsUnavailable = await gatherDownloadFacts().catch(factsUnavailable);
      return unlessJobChanged(job, (current) =>
        beginDownloadTransition(current, facts, (downloadDir) => videoFolders.locate(downloadDir, current)),
      );
    },
    beginTranslation: async (job) => {
      const facts = await gatherBeginTranslationFacts(job).catch(factsUnavailable);
      return unlessJobChanged(job, (current) => beginTranslationTransition(current, facts));
    },
    retryTranslation: async (job) => {
      const facts = await gatherBeginTranslationFacts(job);
      return unlessJobChanged(job, (current) => retryTranslationTransition(current, facts));
    },
    openVideoFolder: async (job) => {
      const videoFolderOnDisk = job.output.videoFolder
        ? await videoFolders.at(job.output, job.videoId).exists()
        : false;
      return unlessJobChanged(job, (current) => openVideoFolderTransition(current, { videoFolderOnDisk }));
    },
    deleteJob: async (job, { deleteFiles }) => {
      if (!deleteFiles || isInspectionStatus(job.status)) {
        return {
          deleteFiles: false,
          transition: unlessJobChanged(job, (current) => deleteTransition(current, { videoFolderInUse: false })),
        };
      }
      const facts = { videoFolderInUse: await jobs.isVideoFolderInUse(job) };
      const { defaultDownloadDir } = await settingsStore.getConfig();
      return {
        deleteFiles: true,
        transition: unlessJobChanged(job, (current) => deleteTransition(current, facts)),
        defaultDownloadDir,
      };
    },
  };
}

const JOB_CHANGED = {
  ok: false,
  code: 'JOB_CHANGED',
  message: '任务状态已变化，请刷新后重试',
} as const satisfies JobCommandRejection;

type JobChangedRejection = typeof JOB_CHANGED;

function unlessJobChanged<Result extends JobTransition | StageTransition>(
  gatheredFrom: Job,
  transition: (current: Job) => Result,
): (current: Job) => Result | JobChangedRejection {
  return (current) => (current.revision === gatheredFrom.revision ? transition(current) : JOB_CHANGED);
}

function factsUnavailable(err: unknown): FactsUnavailable {
  return { unavailable: Error.isError(err) ? err.message : String(err) };
}
