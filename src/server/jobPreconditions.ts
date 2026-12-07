import fs from 'node:fs/promises';
import path from 'node:path';
import {
  beginDownloadTransition,
  beginTranslationTransition,
  createJobTransition,
  deleteTransition,
  isActiveJob,
  openVideoFolderTransition,
  retryDownloadTransition,
  retryTranslationTransition,
  type BeginDownloadFacts,
  type BeginTranslationFacts,
  type DownloadDirCheck,
  type DownloadFacts,
  type FactsUnavailable,
  type JobLifecycleRejection,
  type JobTransition,
} from '../shared/jobLifecycle.js';
import type { CreateJobRequest, Job } from '../shared/types.js';
import { isErrnoCode } from './errno.js';
import { isTranslationConfigured } from './environmentCheck/index.js';
import type { SettingsStore } from './settingsStore.js';
import { isSameVideoFolderPath, type VideoFolders } from './videoFolder/index.js';

export type GatheredTransition = (current: Job) => JobTransition;

export interface JobPreconditionsOptions {
  settingsStore: Pick<SettingsStore, 'getConfig'>;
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
  retryDownload(job: Job): Promise<GatheredTransition>;
  beginDownload(job: Job): Promise<GatheredTransition>;
  beginTranslation(job: Job): Promise<GatheredTransition>;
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
      downloadDir: await createDefaultDownloadDirIfMissing(config.defaultDownloadDir),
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
      if (!deleteFiles) {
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

const JOB_CHANGED: JobLifecycleRejection = {
  ok: false,
  code: 'JOB_CHANGED',
  message: '任务状态已变化，请刷新后重试',
};
function unlessJobChanged(gatheredFrom: Job, command: GatheredTransition): GatheredTransition {
  return (current) => (current.revision === gatheredFrom.revision ? command(current) : JOB_CHANGED);
}

function factsUnavailable(err: unknown): FactsUnavailable {
  return { unavailable: err instanceof Error ? err.message : String(err) };
}

function invalidDir(message: string): DownloadDirCheck {
  return { ok: false, message };
}

async function createDefaultDownloadDirIfMissing(rawDir: string): Promise<DownloadDirCheck> {
  const trimmed = typeof rawDir === 'string' ? rawDir.trim() : '';
  if (!trimmed) {
    return invalidDir('尚未配置默认下载路径，请先前往「设置」页选择有效的默认下载目录。');
  }
  if (!path.isAbsolute(trimmed)) {
    return invalidDir('默认下载路径不是有效的绝对路径，请前往「设置」页重新选择默认下载目录。');
  }

  try {
    const stat = await fs.stat(trimmed);
    if (!stat.isDirectory()) {
      return invalidDir(`默认下载路径指向的不是文件夹（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
    }
    return { ok: true, path: trimmed };
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT')) {
      return invalidDir(`无法访问默认下载路径（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
    }
  }

  try {
    await fs.mkdir(trimmed, { recursive: true });
    return { ok: true, path: trimmed };
  } catch {
    return invalidDir(`无法创建默认下载目录（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
  }
}
