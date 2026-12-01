import fs from 'node:fs/promises';
import { sleep, type Clock } from './clock.js';
import { describeFsError, isErrnoCode } from './errno.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import path from 'node:path';
import type { SubtitleTrack } from '../shared/types.js';

const WINDOWS_LOCK_ERROR_CODES = ['EPERM', 'EBUSY', 'EACCES'];

function isTransientWindowsLockError(err: unknown): boolean {
  return isErrnoCode(err, ...WINDOWS_LOCK_ERROR_CODES);
}

async function removeFileWithRetry(targetPath: string, clock: Clock, maxAttempts = 5): Promise<boolean> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await fs.rm(targetPath, { force: true });
      return true;
    } catch (err) {
      if (isTransientWindowsLockError(err) && attempt + 1 < maxAttempts) {
        await sleep(clock, 30 * (attempt + 1));
        continue;
      }
      return false;
    }
  }
  return false;
}

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ILLEGAL_FILENAME_CHARS_RE = /[\p{Cc}<>:"/\\|?*]+/gu;
const MAX_BASE_FILENAME_LENGTH = 80;

export function sanitizePortableFileName(rawTitle: string, fallback = 'YouTube Video'): string {
  const withoutIllegal = rawTitle
    .replace(ILLEGAL_FILENAME_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');

  const fallbackCleaned =
    fallback
      .replace(ILLEGAL_FILENAME_CHARS_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+|[.\s]+$/g, '') || 'YouTube Video';

  let candidate = withoutIllegal || fallbackCleaned;

  if (candidate.length > MAX_BASE_FILENAME_LENGTH) {
    candidate = candidate
      .slice(0, MAX_BASE_FILENAME_LENGTH)
      .replace(/[.\s]+$/g, '');
    if (!candidate) {
      candidate = fallbackCleaned.slice(0, MAX_BASE_FILENAME_LENGTH);
    }
  }

  if (WINDOWS_RESERVED_NAME_RE.test(candidate)) {
    candidate = `_${candidate}`;
  }

  return candidate;
}

export function sanitizeLanguageTag(languageCode: string): string {
  const cleaned = languageCode
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'und';
}

export interface VideoFolderLayout {
  baseFileName: string;
  folderName: string;
  videoFolder: string;
  sourceSubtitlesDir: string;
  chineseSubtitlePath: string;
  sourceSubtitlePath: string | null;
  bilingualSubtitlePath: string;
}

export function resolveVideoFolderLayout(
  defaultDownloadDir: string,
  title: string,
  videoId: string,
  subtitleTrack: SubtitleTrack | null,
): VideoFolderLayout {
  const safeVideoId = videoId.trim().replace(/[^A-Za-z0-9_-]/g, '') || 'video';
  const baseFileName = sanitizePortableFileName(title, safeVideoId);
  const folderName = `${baseFileName} [${safeVideoId}]`;
  const videoFolder = path.join(path.resolve(defaultDownloadDir), folderName);
  const sourceSubtitlesDir = path.join(videoFolder, 'source');
  const chineseSubtitlePath = path.join(videoFolder, `${baseFileName}.srt`);
  const sourceSubtitlePath =
    subtitleTrack && !subtitleTrack.isChinese
      ? path.join(
          sourceSubtitlesDir,
          `${baseFileName}.${sanitizeLanguageTag(subtitleTrack.languageCode)}.srt`,
        )
      : null;
  const bilingualSubtitlePath = path.join(videoFolder, `${baseFileName}.ass`);

  return {
    baseFileName,
    folderName,
    videoFolder,
    sourceSubtitlesDir,
    chineseSubtitlePath,
    sourceSubtitlePath,
    bilingualSubtitlePath,
  };
}

const YT_DLP_PART_FILE_RE = /\.part(?:-frag\d+)?$/i;

async function removePartFilesInDir(dirPath: string, clock: Clock): Promise<number> {
  let entries: string[];
  try {
    entries = await fs.readdir(dirPath);
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT', 'ENOTDIR')) {
      console.warn(`[BiReel] 无法读取目录以清理临时下载文件：${dirPath}（${describeFsError(err)}）`);
    }
    return 0;
  }

  let removedCount = 0;
  for (const name of entries) {
    if (!YT_DLP_PART_FILE_RE.test(name)) {
      continue;
    }
    const targetPath = path.join(dirPath, name);
    try {
      const stat = await fs.lstat(targetPath);
      if (stat.isFile()) {
        if (await removeFileWithRetry(targetPath, clock)) {
          removedCount += 1;
        }
      }
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT', 'EACCES', 'EPERM')) {
        console.warn(`[BiReel] 清理临时下载文件失败：${targetPath}（${describeFsError(err)}）`);
      }
    }
  }
  return removedCount;
}

export async function cleanupPartFiles(videoFolder: string, clock: Clock): Promise<number> {
  const trimmed = videoFolder.trim();
  if (!trimmed) {
    return 0;
  }
  const rootRemoved = await removePartFilesInDir(trimmed, clock);
  const sourceRemoved = await removePartFilesInDir(path.join(trimmed, 'source'), clock);
  return rootRemoved + sourceRemoved;
}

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
