import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import path from 'node:path';

function normalizePathForCompare(targetPath: string): string {
  return path.resolve(targetPath).toLowerCase();
}

export function isSameVideoFolderPath(a: string, b: string): boolean {
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

function isSameOrAncestorDir(candidateDir: string, protectedDir: string): boolean {
  const rel = path.relative(
    normalizePathForCompare(candidateDir),
    normalizePathForCompare(protectedDir),
  );
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export interface SafeDeleteFolderValidation {
  safe: boolean;
  resolvedPath?: string;
  reason?: string;
}

export function validateSafeVideoFolderForDeletion(
  folderPath: string,
  options: {
    videoId: string;
    defaultDownloadDir?: string;
    dataDir?: string;
    hostPlatform?: HostPlatform;
  },
): SafeDeleteFolderValidation {
  const host = options.hostPlatform ?? currentHostPlatform();
  const trimmed = typeof folderPath === 'string' ? folderPath.trim() : '';
  if (!trimmed || !path.isAbsolute(trimmed)) {
    return {
      safe: false,
      reason: '任务记录中的本地文件夹路径无效，已阻止删除磁盘目录以防误删。',
    };
  }

  const resolved = path.resolve(trimmed);
  const parsedRoot = path.parse(resolved).root;
  if (normalizePathForCompare(resolved) === normalizePathForCompare(parsedRoot)) {
    return {
      safe: false,
      reason: '检测到危险的磁盘根目录路径，已阻止删除磁盘目录。',
    };
  }

  const protectedDirs = [
    options.defaultDownloadDir,
    options.dataDir,
    host.homedir,
    host.cwd,
  ].filter((dir): dir is string => typeof dir === 'string' && dir.trim().length > 0);

  for (const protectedDir of protectedDirs) {
    if (isSameOrAncestorDir(resolved, protectedDir)) {
      return {
        safe: false,
        reason: '检测到父级或受保护系统目录，已阻止删除磁盘目录以防误删其他文件。',
      };
    }
  }

  const safeVideoId = options.videoId.trim().replace(/[^A-Za-z0-9_-]/g, '') || 'video';
  const expectedSuffix = ` [${safeVideoId}]`;
  const folderName = path.basename(resolved);
  if (!folderName.endsWith(expectedSuffix) || folderName.length <= expectedSuffix.length) {
    return {
      safe: false,
      reason: '目标路径不符合 BiReel 视频文件夹命名规范，已阻止删除磁盘目录。',
    };
  }

  return {
    safe: true,
    resolvedPath: resolved,
  };
}
