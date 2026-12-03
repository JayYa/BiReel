import fs from 'node:fs/promises';
import path from 'node:path';
import {
  beginDownloadTransition,
  beginTranslationTransition,
  createJobTransition,
  openVideoFolderTransition,
  retryDownloadTransition,
  retryTranslationTransition,
  type BeginDownloadFacts,
  type BeginTranslationFacts,
  type DownloadDirCheck,
  type DownloadFacts,
  type JobLifecycleRejection,
  type JobTransition,
} from '../shared/jobLifecycle.js';
import type { CreateJobRequest, Job } from '../shared/types.js';
import { isErrnoCode } from './errno.js';
import { isTranslationConfigured, type SettingsStore } from './settingsStore.js';
import type { VideoFolders } from './videoFolder/index.js';

export type JobCommand = (current: Job) => JobTransition;

export interface JobPreconditionsOptions {
  settingsStore: Pick<SettingsStore, 'getConfig'>;
  videoFolders: VideoFolders;
}

export interface NewJob {
  id: string;
  now: string;
  request: CreateJobRequest;
}

export interface JobPreconditions {
  createJob(newJob: NewJob): Promise<JobTransition>;
  retryDownload(job: Job): Promise<JobCommand>;
  beginDownload(job: Job): Promise<JobCommand>;
  beginTranslation(job: Job): Promise<JobCommand>;
  retryTranslation(job: Job): Promise<JobCommand>;
  openVideoFolder(job: Job): Promise<JobCommand>;
}

export function createJobPreconditions(options: JobPreconditionsOptions): JobPreconditions {
  const { settingsStore, videoFolders } = options;

  const gatherDownloadFacts = async (): Promise<DownloadFacts> => {
    const config = await settingsStore.getConfig();
    return {
      translationConfigured: isTranslationConfigured(config),
      downloadDir: await createDefaultDownloadDirIfMissing(config.defaultDownloadDir),
    };
  };

  const gatherBeginDownloadFacts = async (): Promise<BeginDownloadFacts> => {
    const config = await settingsStore.getConfig();
    return { downloadDir: await createDefaultDownloadDirIfMissing(config.defaultDownloadDir) };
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
      const resolveLayout = (downloadDir: string) => videoFolders.locate(downloadDir, job);
      let facts: BeginDownloadFacts;
      try {
        facts = await gatherBeginDownloadFacts();
      } catch (err) {
        facts = { downloadDir: { ok: false, message: `下载失败：${errorReason(err)}` } };
      }
      return unlessJobChanged(job, (current) => beginDownloadTransition(current, facts, resolveLayout));
    },
    beginTranslation: async (job) => {
      try {
        const facts = await gatherBeginTranslationFacts(job);
        return unlessJobChanged(job, (current) => beginTranslationTransition(current, facts));
      } catch (err) {
        return unlessJobChanged(job, failBeginTranslation(`翻译失败：${errorReason(err)}`));
      }
    },
    retryTranslation: async (job) => {
      const facts = await gatherBeginTranslationFacts(job);
      return unlessJobChanged(job, (current) => retryTranslationTransition(current, facts));
    },
    openVideoFolder: async (job) => {
      const videoFolderOnDisk = job.output.videoFolder ? await videoFolders.at(job.output).exists() : false;
      return unlessJobChanged(job, (current) => openVideoFolderTransition(current, { videoFolderOnDisk }));
    },
  };
}

const JOB_CHANGED: JobLifecycleRejection = {
  ok: false,
  code: 'JOB_CHANGED',
  message: '任务状态已变化，请刷新后重试',
};
function unlessJobChanged(gatheredFrom: Job, command: JobCommand): JobCommand {
  return (current) => (current.revision === gatheredFrom.revision ? command(current) : JOB_CHANGED);
}

function failBeginTranslation(errorMessage: string): JobCommand {
  return (current) => {
    const begun = beginTranslationTransition(current, { translationConfigured: false, sourceSubtitleOnDisk: false });
    return begun.ok ? { ok: true, job: { ...begun.job, status: 'translation_failed', errorMessage } } : begun;
  };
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

function errorReason(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
