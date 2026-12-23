import { otherJobsInFolders } from './folderJobs.js';
import {
  beginDownloadTransition,
  beginTranslationTransition,
  deleteTransition,
  isInspectionStatus,
  isActiveJob,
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

import { enqueueExportTransition, exportSubtitle, type ExportFacts } from '../../shared/exportLifecycle.js';

import { hasAssFilter, probeFfmpeg } from '../environmentCheck/index.js';
import type { HostPlatform } from '../hostPlatform.js';
import { isTranslationConfigured, type Settings } from '../settings/index.js';
import { hasNonemptyFile, type VideoFolders } from '../videoFolder/index.js';

export type ConfigReader = Pick<Settings, 'getConfig'>;

export type GatheredTransition = (current: Job) => JobTransition;

export type GatheredStageTransition = (current: Job) => StageTransition | JobChangedRejection;

export interface JobPreconditionsOptions {
  hostPlatform: HostPlatform;
  settingsStore: ConfigReader;
  videoFolders: VideoFolders;
  jobs: { list(): Promise<Job[]> };
}

export type GatheredDeletion =
  | { deleteFiles: false; transition: GatheredTransition }
  | { deleteFiles: true; transition: GatheredTransition; defaultDownloadDir: string };

export interface JobPreconditions {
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
      sourceSubtitleOnDisk: await videoFolders.at(job.output).hasSourceSubtitle(),
    };
  };

  return {
    exportJob: async (job, revision) => {
      const facts: ExportFacts = {
        sourceOnDisk: false,
        subtitleOnDisk: false,
        ffmpegAvailable: false,
        assFilter: false,
      };
      if (job.revision === revision && (job.status === 'completed' || job.status === 'export_failed')) {
        facts.sourceOnDisk = await hasNonemptyFile(job.output.videoFilePath);
        facts.subtitleOnDisk = await hasNonemptyFile(exportSubtitle(job));
        if (facts.sourceOnDisk && (!job.subtitleTrack || facts.subtitleOnDisk)) {
          const config = await settingsStore.getConfig();
          const ffmpeg = await probeFfmpeg(hostPlatform, config.binaries.ffmpegPath);
          facts.ffmpegAvailable = ffmpeg.available;
          facts.assFilter =
            ffmpeg.available && !!job.subtitleTrack && (await hasAssFilter(hostPlatform, ffmpeg.resolvedPath));
        }
      }
      return unlessJobChanged(job, (current) => enqueueExportTransition(current, revision, facts));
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
      const videoFolderOnDisk = job.output.videoFolder ? await videoFolders.at(job.output).exists() : false;
      return unlessJobChanged(job, (current) => openVideoFolderTransition(current, { videoFolderOnDisk }));
    },
    deleteJob: async (job, { deleteFiles }) => {
      if (!deleteFiles || isInspectionStatus(job.status)) {
        return {
          deleteFiles: false,
          transition: unlessJobChanged(job, (current) => deleteTransition(current, { videoFolderInUse: false })),
        };
      }
      const videoFolderInUse = otherJobsInFolders(await jobs.list(), job.id, [job.output]).some(isActiveJob);
      const { defaultDownloadDir } = await settingsStore.getConfig();
      return {
        deleteFiles: true,
        transition: unlessJobChanged(job, (current) => deleteTransition(current, { videoFolderInUse })),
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
  return { unavailable: err instanceof Error ? err.message : String(err) };
}
