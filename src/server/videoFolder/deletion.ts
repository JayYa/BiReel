import fs from 'node:fs/promises';
import path from 'node:path';
import type { Clock } from '../clock.js';
import { isErrnoCode } from '../errno.js';
import type { HostPlatform } from '../hostPlatform.js';
import { invalidVideoFolderPathError, VideoFolderError } from './errors.js';
import { safeVideoIdOf, type FolderPaths } from './naming.js';
import { removeTreeWithRetry } from './removal.js';

export interface RemoveOptions {
  defaultDownloadDir: string;
  videoId: string;
}

export interface DeletionContext {
  clock: Clock;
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

function unsafe(message: string): VideoFolderError {
  return new VideoFolderError('unsafe_path', message);
}

function resolveSafeTarget(folderPath: string, options: RemoveOptions, context: DeletionContext): string {
  const trimmed = folderPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) {
    throw invalidVideoFolderPathError();
  }

  const resolved = path.resolve(trimmed);
  if (isSameVideoFolderPath(resolved, path.parse(resolved).root)) {
    throw unsafe('检测到危险的磁盘根目录路径，已阻止删除磁盘目录。');
  }

  const protectedDirs = [
    options.defaultDownloadDir,
    context.dataDir,
    context.host.homedir,
    context.host.cwd,
  ].filter((dir) => dir.trim().length > 0);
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
    'delete_failed',
    `删除本地文件夹失败：${err instanceof Error ? err.message : String(err)}`,
  );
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
    await removeTreeWithRetry(target, context.clock);
  } catch (err) {
    throw deleteFailed(err);
  }
  return true;
}
