import fs from 'node:fs/promises';
import type { Job, JobStatus } from '../shared/types.js';
import type { HostPlatform } from './hostPlatform.js';
import { isSameVideoFolderPath, validateSafeVideoFolderForDeletion } from './mediaFiles.js';
import { JobValidationError } from './jobValidation.js';

export async function deleteJobVideoFolder(params: {
  job: Job;
  loadAllJobs: () => Promise<Job[]>;
  activeStatuses: ReadonlySet<JobStatus>;
  defaultDownloadDir: string;
  dataDir: string;
  hostPlatform: HostPlatform;
}): Promise<boolean> {
  const { job, activeStatuses } = params;
  const validation = validateSafeVideoFolderForDeletion(job.output.videoFolder, {
    videoId: job.videoId,
    defaultDownloadDir: params.defaultDownloadDir,
    dataDir: params.dataDir,
    hostPlatform: params.hostPlatform,
  });
  if (!validation.safe || !validation.resolvedPath) {
    throw new JobValidationError(
      validation.reason ?? '目标本地文件夹路径不安全，已阻止删除。',
      400,
      'UNSAFE_VIDEO_FOLDER_PATH',
    );
  }

  const targetResolved = validation.resolvedPath;
  const allJobs = await params.loadAllJobs();
  const sharedWithActiveJob = allJobs.some((other) => {
    if (other.id === job.id || !activeStatuses.has(other.status)) {
      return false;
    }
    const otherFolder = other.output.videoFolder?.trim();
    if (!otherFolder) return false;
    return isSameVideoFolderPath(otherFolder, targetResolved);
  });
  if (sharedWithActiveJob) {
    throw new JobValidationError(
      '该本地文件夹正被另一个进行中的任务使用，请先取消该任务后再删除文件夹。',
      409,
      'VIDEO_FOLDER_IN_USE',
    );
  }

  try {
    const stat = await fs.lstat(targetResolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new JobValidationError(
        '目标路径不是常规本地文件夹，已阻止删除磁盘目录。',
        400,
        'UNSAFE_VIDEO_FOLDER_PATH',
      );
    }
    await fs.rm(targetResolved, { recursive: true, force: true });
    return true;
  } catch (err) {
    if (err instanceof JobValidationError) {
      throw err;
    }
    const code = (err as { code?: string } | null)?.code;
    if (code !== 'ENOENT') {
      throw new JobValidationError(
        `删除本地文件夹失败：${err instanceof Error ? err.message : String(err)}`,
        500,
        'DELETE_FILES_FAILED',
      );
    }
    return false;
  }
}
