import fs from 'node:fs/promises';
import path from 'node:path';
import { isErrnoCode } from './errno.js';
import type { VideoFolderLayout } from './mediaFiles.js';

const VIDEO_CONTAINER_EXTS = ['.mp4', '.mkv', '.webm', '.mov'] as const;
const SUBTITLE_EXTS = ['.vtt', '.srt'] as const;

export async function listExistingVideoFiles(
  videoFolder: string,
  baseFileName: string,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  let entries: string[];
  try {
    entries = await fs.readdir(videoFolder);
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT', 'ENOTDIR')) {
      return result;
    }
    throw err;
  }
  const baseLower = baseFileName.toLowerCase();
  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    const stem = name.slice(0, name.length - ext.length).toLowerCase();
    if (stem === baseLower && (VIDEO_CONTAINER_EXTS as readonly string[]).includes(ext)) {
      const fullPath = path.join(videoFolder, name);
      try {
        const stat = await fs.stat(fullPath);
        result.set(fullPath, stat.mtimeMs);
      } catch (err) {
        if (!isErrnoCode(err, 'ENOENT')) {
          throw err;
        }
      }
    }
  }
  return result;
}

export async function resolveProducedVideoFile(
  videoFolder: string,
  baseFileName: string,
  beforeFiles: Map<string, number>,
): Promise<string | null> {
  const afterFiles = await listExistingVideoFiles(videoFolder, baseFileName);
  if (afterFiles.size === 0) {
    return null;
  }

  const newlyCreated: string[] = [];
  const updated: string[] = [];
  for (const [filePath, mtimeMs] of afterFiles.entries()) {
    const prevMtime = beforeFiles.get(filePath);
    if (prevMtime === undefined) {
      newlyCreated.push(filePath);
    } else if (mtimeMs > prevMtime) {
      updated.push(filePath);
    }
  }

  const pickBest = (candidates: string[]): string => {
    const sorted = [...candidates].sort((a, b) => {
      const extA = path.extname(a).toLowerCase();
      const extB = path.extname(b).toLowerCase();
      if (extA === '.mp4' && extB !== '.mp4') return -1;
      if (extB === '.mp4' && extA !== '.mp4') return 1;
      if (extA === '.mkv' && extB !== '.mkv') return -1;
      if (extB === '.mkv' && extA !== '.mkv') return 1;
      return (afterFiles.get(b) ?? 0) - (afterFiles.get(a) ?? 0);
    });
    return sorted[0]!;
  };

  const chosen =
    newlyCreated.length > 0
      ? pickBest(newlyCreated)
      : updated.length > 0
        ? pickBest(updated)
        : pickBest(Array.from(afterFiles.keys()));

  for (const existingPath of afterFiles.keys()) {
    if (existingPath !== chosen) {
      await fs.rm(existingPath, { force: true }).catch(() => {});
    }
  }

  return chosen;
}

export async function findDownloadedSourceSubtitle(
  videoFolder: string,
  baseFileName: string,
  languageCode: string,
): Promise<string | null> {
  const entries = await fs.readdir(videoFolder);
  const prefix = `${baseFileName}.`.toLowerCase();
  const langLower = languageCode.trim().toLowerCase();
  const rootChineseSrt = `${baseFileName}.srt`.toLowerCase();

  const candidates = entries.filter((name) => {
    const lower = name.toLowerCase();
    if (lower === rootChineseSrt) {
      return false;
    }
    if (!lower.startsWith(prefix)) {
      return false;
    }
    const ext = path.extname(lower);
    return (SUBTITLE_EXTS as readonly string[]).includes(ext);
  });

  if (candidates.length === 0) {
    return null;
  }

  const exactMatches = candidates.filter((name) => {
    const lower = name.toLowerCase();
    const middle = lower.slice(prefix.length, lower.length - path.extname(lower).length);
    return middle === langLower;
  });

  const prefixMatches = candidates.filter((name) => {
    const lower = name.toLowerCase();
    const middle = lower.slice(prefix.length, lower.length - path.extname(lower).length);
    return middle.startsWith(langLower);
  });

  const pool =
    exactMatches.length > 0 ? exactMatches : prefixMatches.length > 0 ? prefixMatches : candidates;

  pool.sort((a, b) => {
    const extA = path.extname(a).toLowerCase();
    const extB = path.extname(b).toLowerCase();
    if (extA === '.srt' && extB !== '.srt') return -1;
    if (extB === '.srt' && extA !== '.srt') return 1;
    return a.localeCompare(b);
  });

  return path.join(videoFolder, pool[0]!);
}

export async function removeIntermediateSubtitleFiles(
  videoFolder: string,
  baseFileName: string,
): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(videoFolder);
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT', 'ENOTDIR')) {
      return;
    }
    throw err;
  }
  const prefix = `${baseFileName}.`.toLowerCase();
  const rootChineseSrt = `${baseFileName}.srt`.toLowerCase();
  for (const name of entries) {
    const lower = name.toLowerCase();
    if (lower === rootChineseSrt) continue;
    const ext = path.extname(lower);
    if (lower.startsWith(prefix) && (SUBTITLE_EXTS as readonly string[]).includes(ext)) {
      await fs.rm(path.join(videoFolder, name), { force: true }).catch(() => {});
    }
  }
}

export async function removeConflictingRootSubtitles(
  layout: VideoFolderLayout,
  keep: 'none' | 'chinese' | 'bilingual',
): Promise<void> {
  if (keep !== 'chinese') {
    await fs.rm(layout.chineseSubtitlePath, { force: true }).catch(() => {});
  }
  if (keep !== 'bilingual') {
    await fs.rm(layout.bilingualSubtitlePath, { force: true }).catch(() => {});
  }
}
