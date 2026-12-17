import {
  beginDownloadTransition,
  beginTranslationTransition,
  createJobTransition,
  deleteTransition,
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
import type { CreateJobRequest, Job } from '../../shared/types.js';
import { isTranslationConfigured, type SettingsStore } from '../settings/index.js';
import { isSameVideoFolderPath, type VideoFolders } from '../videoFolder/index.js';
import { validateStartDownload } from './jobValidation.js';

export type ConfigReader = Pick<SettingsStore, 'getConfig'>;

export type GatheredTransition = (current: Job) => JobTransition;

export type GatheredStageTransition = (current: Job) => StageTransition | JobChangedRejection;

export interface JobPreconditionsOptions {
  settingsStore: ConfigReader;
  videoFolders: VideoFolders;
  jobs: { list(): Promise<Job[]> };
}

export type GatheredDeletion =
  | { deleteFiles: false; transition: GatheredTransition }
  | { deleteFiles: true; transition: GatheredTransition; defaultDownloadDir: string };

export interface NewJob {
  id: string;
  now: string;
  request: CreateJobRequest;
}

export interface JobPreconditions {
  createJob(newJob: NewJob): Promise<JobTransition>;
  startDownload(job: Job, input: unknown): Promise<GatheredTransition>;
  retryDownload(job: Job): Promise<GatheredTransition>;
  beginDownload(job: Job): Promise<GatheredStageTransition>;
  beginTranslation(job: Job): Promise<GatheredStageTransition>;
  retryTranslation(job: Job): Promise<GatheredTransition>;
  openVideoFolder(job: Job): Promise<GatheredTransition>;
  deleteJob(job: Job, options: { deleteFiles: boolean }): Promise<GatheredDeletion>;
}

export function createJobPreconditions(options: JobPreconditionsOptions): JobPreconditions {
  const { settingsStore, videoFolders, jobs } = options;

  const videoFolderInUseByOtherActiveJob = async (job: Job): Promise<boolean> => {
    const folder = job.output.videoFolder.trim();
    if (!folder) {
      return false;
    }
    return (await jobs.list()).some((other) => {
      const otherFolder = other.output.videoFolder.trim();
      return (
        other.id !== job.id &&
        isActiveJob(other) &&
        otherFolder.length > 0 &&
        isSameVideoFolderPath(otherFolder, folder)
      );
    });
  };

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
    createJob: async ({ id, now, request }) =>
      createJobTransition({
        id,
        now,
        request,
        facts: await gatherDownloadFacts(),
        resolveLayout: (downloadDir) => videoFolders.locate(downloadDir, request.video),
      }),
    startDownload: async (job, input) => {
      const request = validateStartDownload(job, input);
      if (!request) return () => JOB_CHANGED;
      const facts = await gatherDownloadFacts();
      return unlessJobChanged(job, (current) =>
        startDownloadTransition(current, request, facts, (dir) => videoFolders.locate(dir, current)),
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
      if (!deleteFiles || job.status === 'inspected' || job.status === 'inspection_failed') {
        return {
          deleteFiles: false,
          transition: unlessJobChanged(job, (current) => deleteTransition(current, { videoFolderInUse: false })),
        };
      }
      const videoFolderInUse = await videoFolderInUseByOtherActiveJob(job);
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
