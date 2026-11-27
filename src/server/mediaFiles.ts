import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import path from 'node:path';
import type { SubtitleTrack } from '../shared/types.js';
import type { YtDlpDownloadProgress } from './hostAdapter.js';
import { parseSubtitleCues } from './subtitlePipeline.js';

const WINDOWS_LOCK_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isTransientWindowsLockError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return typeof code === 'string' && WINDOWS_LOCK_ERROR_CODES.has(code);
}

export interface AtomicWriteOptions {
  /**
   * POSIX mode for the written file. The temporary file is created with this mode and
   * re-applied with chmod (umask-proof) before the rename, so the final file never exists
   * with looser permissions.
   */
  mode?: number;
}

export async function atomicWriteText(
  filePath: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  try {
    if (options.mode === undefined) {
      await fs.writeFile(tempFile, content, 'utf8');
    } else {
      await fs.writeFile(tempFile, content, { encoding: 'utf8', mode: options.mode });
      await fs.chmod(tempFile, options.mode);
    }
  } catch (err) {
    await fs.rm(tempFile, { force: true }).catch(() => {});
    throw err;
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(tempFile, filePath);
      return;
    } catch (err) {
      if (isTransientWindowsLockError(err)) {
        lastError = err;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
        continue;
      }
      await fs.rm(tempFile, { force: true }).catch(() => {});
      throw err;
    }
  }

  await fs.rm(tempFile, { force: true }).catch(() => {});
  throw lastError;
}

export async function atomicWriteJson(
  filePath: string,
  payload: unknown,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await atomicWriteText(filePath, JSON.stringify(payload, null, 2), options);
}

async function removeFileWithRetry(targetPath: string, maxAttempts = 5): Promise<boolean> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await fs.rm(targetPath, { force: true });
      return true;
    } catch (err) {
      if (isTransientWindowsLockError(err) && attempt + 1 < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1)));
        continue;
      }
      return false;
    }
  }
  return false;
}

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
// oxlint-disable-next-line no-control-regex -- strip Windows-illegal ASCII control characters from filenames
const ILLEGAL_FILENAME_CHARS_RE = /[\u0000-\u001f<>:"/\\|?*]+/g;
const MAX_BASE_FILENAME_LENGTH = 80;

/**
 * Produce a portable filename by applying the strictest (Windows-level) rules on every
 * platform: illegal characters, reserved device names and trailing dots/spaces are removed.
 * This keeps downloads usable when copied to exFAT drives or Windows network shares,
 * even if BiReel itself runs on macOS or Linux.
 */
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

function formatSrtTimestampFromMs(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const millis = clamped % 1000;
  const totalSeconds = Math.floor(clamped / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function normalizeSubtitleToSrt(rawContent: string): string {
  const cues = parseSubtitleCues(
    rawContent,
    '字幕文件内容为空或格式无法解析，无法规范化为 .srt',
  );
  return `${cues
    .map(
      (cue) =>
        `${cue.index}\n${formatSrtTimestampFromMs(cue.startMs)} --> ${formatSrtTimestampFromMs(cue.endMs)}\n${cue.text}`,
    )
    .join('\n\n')}\n`;
}

const YT_DLP_PROGRESS_RE =
  /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(~?\S+)(?:\s+in\s+\S+)?(?:\s+at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i;

export function parseYtDlpProgressLine(rawLine: string): YtDlpDownloadProgress | null {
  const trimmed = rawLine.trim();
  const match = trimmed.match(YT_DLP_PROGRESS_RE);
  if (!match) {
    return null;
  }

  const percent = Number.parseFloat(match[1]!);
  if (!Number.isFinite(percent)) {
    return null;
  }

  const totalSizeText = match[2] && match[2] !== 'N/A' ? match[2] : undefined;
  const speedText = match[3] && match[3] !== 'Unknown' && match[3] !== 'N/A' ? match[3] : undefined;
  const etaText = match[4] && match[4] !== 'Unknown' && match[4] !== 'N/A' ? match[4] : undefined;

  return {
    percent: Math.min(100, Math.max(0, percent)),
    ...(totalSizeText ? { totalSizeText } : {}),
    ...(speedText ? { speedText } : {}),
    ...(etaText ? { etaText } : {}),
    rawLine: trimmed,
  };
}

const YT_DLP_PART_FILE_RE = /\.part(?:-frag\d+)?$/i;

async function removePartFilesInDir(dirPath: string): Promise<number> {
  let entries: string[];
  try {
    entries = await fs.readdir(dirPath);
  } catch {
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
        if (await removeFileWithRetry(targetPath)) {
          removedCount += 1;
        }
      }
    } catch {
      // Ignore vanished or inaccessible entries
    }
  }
  return removedCount;
}

export async function cleanupPartFiles(videoFolder: string): Promise<number> {
  const trimmed = videoFolder.trim();
  if (!trimmed) {
    return 0;
  }
  const rootRemoved = await removePartFilesInDir(trimmed);
  const sourceRemoved = await removePartFilesInDir(path.join(trimmed, 'source'));
  return rootRemoved + sourceRemoved;
}

/**
 * Normalize a path for VideoFolder deletion safety checks. Comparison is case-insensitive
 * on every platform on purpose: in these checks, "same path" only ever leads to refusing a
 * delete, never to deleting something. Treating case variants as equal is therefore always
 * the conservative choice, and it avoids guessing whether a macOS/Linux volume is
 * case-sensitive.
 */
function normalizePathForCompare(targetPath: string): string {
  return path.resolve(targetPath).toLowerCase();
}

/** Whether two paths refer to the same VideoFolder for deletion safety checks. */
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
    /** Host platform information; defaults to the current process. */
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
    process.cwd(),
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
