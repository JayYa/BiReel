import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SubtitleTrack } from '../shared/types.js';
import type { YtDlpDownloadProgress } from './hostAdapter.js';

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ILLEGAL_FILENAME_CHARS_RE = /[\u0000-\u001f<>:"/\\|?*]+/g;
const MAX_BASE_FILENAME_LENGTH = 80;

export function sanitizeWindowsFileName(rawTitle: string, fallback = 'YouTube Video'): string {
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
  const baseFileName = sanitizeWindowsFileName(title, safeVideoId);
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

function formatSrtTimestamp(rawTimestamp: string): string | null {
  const trimmed = rawTimestamp.trim();
  const match = trimmed.match(/^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!match) {
    return null;
  }
  const hours = (match[1] ?? '00').padStart(2, '0');
  const minutes = match[2]!;
  const seconds = match[3]!;
  const millis = match[4]!.padEnd(3, '0');
  return `${hours}:${minutes}:${seconds},${millis}`;
}

function decodeSubtitleEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function cleanCueTextLine(line: string): string {
  const withoutTags = line
    .replace(/<\d{1,2}:\d{2}:\d{2}[.,]\d{1,3}>/g, '')
    .replace(/<\d{2}:\d{2}[.,]\d{1,3}>/g, '')
    .replace(/<\/?(?:c|b|i|u|v|lang|ruby|rt)(?:\.[^>]*)?(?:\s[^>]*)?>/gi, '');
  return decodeSubtitleEntities(withoutTags).trimEnd();
}

export function normalizeSubtitleToSrt(rawContent: string): string {
  const normalizedInput = rawContent.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalizedInput.split(/\n{2,}/);
  const cues: Array<{ start: string; end: string; lines: string[] }> = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line, idx, arr) => !(idx === 0 && line.trim() === '') && !(idx === arr.length - 1 && line.trim() === ''));

    if (lines.length === 0) {
      continue;
    }

    const firstTrimmed = lines[0]!.trim();
    if (
      firstTrimmed.startsWith('WEBVTT') ||
      firstTrimmed.startsWith('NOTE') ||
      firstTrimmed.startsWith('STYLE') ||
      firstTrimmed.startsWith('REGION')
    ) {
      continue;
    }

    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) {
      continue;
    }

    const timingLine = lines[timingIndex]!.trim();
    const timingMatch = timingLine.match(
      /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{1,3})(?:\s.*)?$/,
    );
    if (!timingMatch) {
      continue;
    }

    const start = formatSrtTimestamp(timingMatch[1]!);
    const end = formatSrtTimestamp(timingMatch[2]!);
    if (!start || !end) {
      continue;
    }

    const textLines = lines
      .slice(timingIndex + 1)
      .map(cleanCueTextLine)
      .filter((line) => line.trim().length > 0);

    if (textLines.length === 0) {
      continue;
    }

    cues.push({ start, end, lines: textLines });
  }

  if (cues.length === 0) {
    throw new Error('字幕文件内容为空或格式无法解析，无法规范化为 .srt');
  }

  return `${cues
    .map((cue, index) => `${index + 1}\n${cue.start} --> ${cue.end}\n${cue.lines.join('\n')}`)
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
        await fs.rm(targetPath, { force: true });
        removedCount += 1;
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

function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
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
  },
): SafeDeleteFolderValidation {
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
    os.homedir(),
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
