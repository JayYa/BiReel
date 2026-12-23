import { renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sleep, systemClock } from '../clock.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CodedError } from '../codedError.js';
import { isWindowsLockError, isErrnoCode } from '../errno.js';
import type { HostPlatform } from '../hostPlatform.js';
import { rmRetryingLocks, removeTreeWithRetry } from './files.js';
import { pathsOf, safeVideoIdOf, type FolderPaths } from './naming.js';

export interface RemoveOptions {
  defaultDownloadDir: string;
  videoId: string;
}

export interface DeletionContext {
  host: HostPlatform;
  dataDir: string;
}

function normalizeForCompare(targetPath: string): string {
  return path.resolve(targetPath).toLowerCase();
}

export function isSameVideoFolderPath(a: string, b: string): boolean {
  return normalizeForCompare(a) === normalizeForCompare(b);
}

function isSameOrAncestorDir(candidateDir: string, protectedDir: string): boolean {
  const rel = path.relative(normalizeForCompare(candidateDir), normalizeForCompare(protectedDir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

class VideoFolderError extends CodedError<'UNSAFE_VIDEO_FOLDER_PATH' | 'DELETE_FILES_FAILED'> {}

function unsafe(message: string): VideoFolderError {
  return new VideoFolderError('UNSAFE_VIDEO_FOLDER_PATH', message);
}

function resolveSafeTarget(folderPath: string, options: RemoveOptions, context: DeletionContext): string {
  const trimmed = folderPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) {
    throw unsafe('任务记录中的本地文件夹路径无效，已阻止删除磁盘目录以防误删。');
  }

  const resolved = path.resolve(trimmed);
  if (isSameVideoFolderPath(resolved, path.parse(resolved).root)) {
    throw unsafe('检测到危险的磁盘根目录路径，已阻止删除磁盘目录。');
  }

  const protectedDirs = [options.defaultDownloadDir, context.dataDir, context.host.homedir, context.host.cwd].filter(
    (dir) => dir.trim().length > 0,
  );
  if (protectedDirs.some((dir) => isSameOrAncestorDir(resolved, dir))) {
    throw unsafe('检测到父级或受保护系统目录，已阻止删除磁盘目录以防误删其他文件。');
  }

  const expectedSuffix = ` [${safeVideoIdOf(options.videoId)}]`;
  const folderName = path.basename(resolved);
  if (!folderName.endsWith(expectedSuffix) || folderName.length <= expectedSuffix.length) {
    throw unsafe('目标路径不符合 BiReel 视频文件夹命名规范，已阻止删除磁盘目录。');
  }

  return resolved;
}

function deleteFailed(err: unknown): VideoFolderError {
  return new VideoFolderError(
    'DELETE_FILES_FAILED',
    `删除本地文件夹失败：${err instanceof Error ? err.message : String(err)}`,
  );
}

async function safeExportTarget(paths: FolderPaths, videoId: string) {
  const { videoFolder, baseFileName, exportVideo } = paths;
  if (
    !baseFileName ||
    !path.isAbsolute(videoFolder) ||
    path.dirname(exportVideo) !== videoFolder ||
    path.basename(videoFolder) !== baseFileName + ' [' + safeVideoIdOf(videoId) + ']'
  )
    throw unsafe('导出文件路径无效，已阻止操作。');
  const stat = await fs.lstat(videoFolder);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw unsafe('视频文件夹不是常规目录，已阻止操作。');
  return exportVideo;
}

export async function removeExportedVideo(
  location: Pick<FolderPaths, 'videoFolder' | 'baseFileName'>,
  videoId: string,
) {
  if (!location.videoFolder) return;
  try {
    await rmRetryingLocks(await safeExportTarget(pathsOf(location), videoId), false);
  } catch (error) {
    if (error instanceof VideoFolderError) throw error;
    if (!isErrnoCode(error, 'ENOENT')) throw deleteFailed(error);
  }
}

export async function publishExport(
  paths: FolderPaths,
  videoId: string,
  source: string | null,
  signal: AbortSignal,
  encode: (temp: string) => Promise<void>,
) {
  const target = await safeExportTarget(paths, videoId);
  if (!source || path.dirname(source) !== paths.videoFolder || isSameVideoFolderPath(source, target))
    throw unsafe('源视频路径无效，已阻止导出。');
  const temporary = /^\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp\.(mp4|ass)$/;
  for (const name of await fs.readdir(paths.videoFolder)) {
    if (temporary.test(name) && !isSameVideoFolderPath(path.join(paths.videoFolder, name), source))
      await rmRetryingLocks(path.join(paths.videoFolder, name), false);
  }
  const temp = path.join(paths.videoFolder, '.' + randomUUID() + '.tmp.mp4');
  try {
    signal.throwIfAborted();
    await encode(temp);
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      try {
        renameSync(temp, target);
        return target;
      } catch (err) {
        if (attempt >= 5 || !isWindowsLockError(err)) throw err;
        await sleep(systemClock, 30 * attempt);
      }
    }
  } catch (err) {
    await rmRetryingLocks(temp, false);
    throw err;
  }
}

export async function removeVideoFolder(
  paths: FolderPaths,
  options: RemoveOptions,
  context: DeletionContext,
): Promise<boolean> {
  const target = resolveSafeTarget(paths.videoFolder, options, context);

  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT')) {
      return false;
    }
    throw deleteFailed(err);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw unsafe('目标路径不是常规本地文件夹，已阻止删除磁盘目录。');
  }

  try {
    await removeTreeWithRetry(target);
  } catch (err) {
    throw deleteFailed(err);
  }
  return true;
}
