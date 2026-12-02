import fs from 'node:fs/promises';
import path from 'node:path';
import type { DownloadedFiles, DownloadOutcome } from '../../shared/jobLifecycle.js';
import type { SubtitleTrack } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import { isErrnoCode } from '../errno.js';
import { NoUsableCueError, normalizeSubtitleToSrt } from '../subtitlePipeline.js';
import { sourceSubtitlePathOf, type FolderPaths } from './naming.js';
import { overwrite, removeWithRetry } from './removal.js';

const VIDEO_CONTAINER_EXTS: readonly string[] = ['.mp4', '.mkv', '.webm', '.mov'];
const SUBTITLE_EXTS: readonly string[] = ['.vtt', '.srt'];

export interface DownloadTarget {
  outputDir: string;
  baseFileName: string;
}

export type DownloadRun = (target: DownloadTarget) => Promise<'downloaded' | 'stopped'>;

export type ReceivedDownload = DownloadOutcome | { kind: 'stopped' };

async function listNames(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT', 'ENOTDIR')) {
      return [];
    }
    throw err;
  }
}

async function snapshotVideoFiles(paths: FolderPaths): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const baseLower = paths.baseFileName.toLowerCase();
  for (const name of await listNames(paths.videoFolder)) {
    const ext = path.extname(name).toLowerCase();
    const stem = name.slice(0, name.length - ext.length).toLowerCase();
    if (stem !== baseLower || !VIDEO_CONTAINER_EXTS.includes(ext)) {
      continue;
    }
    const fullPath = path.join(paths.videoFolder, name);
    try {
      result.set(fullPath, (await fs.stat(fullPath)).mtimeMs);
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT')) {
        throw err;
      }
    }
  }
  return result;
}

function containerRank(filePath: string): number {
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.mp4' ? 0 : ext === '.mkv' ? 1 : 2;
}

async function settleProducedVideo(
  paths: FolderPaths,
  before: Map<string, number>,
  clock: Clock,
): Promise<string | null> {
  const after = await snapshotVideoFiles(paths);
  const newlyCreated: string[] = [];
  const updated: string[] = [];
  for (const [filePath, mtimeMs] of after.entries()) {
    const previous = before.get(filePath);
    if (previous === undefined) {
      newlyCreated.push(filePath);
    } else if (mtimeMs > previous) {
      updated.push(filePath);
    }
  }

  const pool = newlyCreated.length > 0 ? newlyCreated : updated.length > 0 ? updated : [...after.keys()];
  const [chosen] = pool.sort(
    (a, b) => containerRank(a) - containerRank(b) || (after.get(b) ?? 0) - (after.get(a) ?? 0),
  );
  if (chosen === undefined) {
    return null;
  }

  for (const existing of after.keys()) {
    if (existing !== chosen) {
      await removeWithRetry(existing, clock);
    }
  }
  return chosen;
}

function intermediateSubtitleNames(names: string[], baseFileName: string): string[] {
  const prefix = `${baseFileName}.`.toLowerCase();
  const rootChineseSrt = `${baseFileName}.srt`.toLowerCase();
  return names.filter((name) => {
    const lower = name.toLowerCase();
    return lower !== rootChineseSrt && lower.startsWith(prefix) && SUBTITLE_EXTS.includes(path.extname(lower));
  });
}

async function removeIntermediateSubtitles(paths: FolderPaths, clock: Clock): Promise<void> {
  const names = intermediateSubtitleNames(await listNames(paths.videoFolder), paths.baseFileName);
  for (const name of names) {
    await removeWithRetry(path.join(paths.videoFolder, name), clock);
  }
}

async function findDownloadedSubtitle(paths: FolderPaths, languageCode: string): Promise<string | null> {
  const candidates = intermediateSubtitleNames(await fs.readdir(paths.videoFolder), paths.baseFileName);
  const prefixLength = `${paths.baseFileName}.`.toLowerCase().length;
  const langLower = languageCode.trim().toLowerCase();
  const languageOf = (name: string) => name.toLowerCase().slice(prefixLength, name.length - path.extname(name).length);

  const exact = candidates.filter((name) => languageOf(name) === langLower);
  const prefixed = candidates.filter((name) => languageOf(name).startsWith(langLower));
  const pool = exact.length > 0 ? exact : prefixed.length > 0 ? prefixed : candidates;

  const [best] = pool.sort((a, b) => {
    const srtA = path.extname(a).toLowerCase() === '.srt' ? 0 : 1;
    const srtB = path.extname(b).toLowerCase() === '.srt' ? 0 : 1;
    return srtA - srtB || a.localeCompare(b);
  });
  return best === undefined ? null : path.join(paths.videoFolder, best);
}

function tryNormalizeSubtitleToSrt(rawContent: string): string | null {
  try {
    return normalizeSubtitleToSrt(rawContent);
  } catch (err) {
    if (err instanceof NoUsableCueError) {
      return null;
    }
    throw err;
  }
}

async function removeConflictingRootSubtitles(
  paths: FolderPaths,
  keep: 'none' | 'chinese',
  clock: Clock,
): Promise<void> {
  if (keep !== 'chinese') {
    await removeWithRetry(paths.chineseSubtitle, clock);
  }
  await removeWithRetry(paths.bilingualSubtitle, clock);
}

export async function receiveDownload(
  paths: FolderPaths,
  track: SubtitleTrack | null,
  download: DownloadRun,
  clock: Clock,
): Promise<ReceivedDownload> {
  await fs.mkdir(paths.videoFolder, { recursive: true });
  const before = await snapshotVideoFiles(paths);
  if (track) {
    await removeIntermediateSubtitles(paths, clock);
  }

  if ((await download({ outputDir: paths.videoFolder, baseFileName: paths.baseFileName })) === 'stopped') {
    return { kind: 'stopped' };
  }

  const videoFilePath = await settleProducedVideo(paths, before, clock);
  if (!videoFilePath) {
    return {
      kind: 'failed',
      errorMessage: '下载进程已结束，但未在目标目录中找到生成的视频文件（.mp4 / .mkv）。',
      produced: null,
    };
  }

  const files: DownloadedFiles = {
    videoFolder: paths.videoFolder,
    baseFileName: paths.baseFileName,
    videoFilePath,
  };

  if (!track) {
    await removeIntermediateSubtitles(paths, clock);
    await removeConflictingRootSubtitles(paths, 'none', clock);
    return { kind: 'no_subtitle', ...files };
  }

  const downloaded = await findDownloadedSubtitle(paths, track.languageCode);
  if (!downloaded) {
    return {
      kind: 'failed',
      errorMessage: `未找到下载的字幕文件（${track.languageCode}），请重试或更换字幕轨道。`,
      produced: files,
    };
  }

  const normalizedSrt = tryNormalizeSubtitleToSrt(await fs.readFile(downloaded, 'utf8'));
  if (normalizedSrt === null) {
    await removeIntermediateSubtitles(paths, clock);
    return {
      kind: 'failed',
      errorMessage: `所选字幕轨道（${track.languageCode}）内容为空或无法解析，请重试或更换字幕轨道。`,
      produced: files,
    };
  }

  if (track.isChinese) {
    await keepSubtitle(paths, paths.chineseSubtitle, normalizedSrt, 'chinese', clock);
    return { kind: 'chinese', ...files, chineseSubtitlePath: paths.chineseSubtitle };
  }

  const sourceSubtitlePath = sourceSubtitlePathOf(paths, track.languageCode);
  await fs.mkdir(paths.sourceDir, { recursive: true });
  await keepSubtitle(paths, sourceSubtitlePath, normalizedSrt, 'none', clock);
  return { kind: 'source_subtitle', ...files, sourceSubtitlePath };
}

async function keepSubtitle(
  paths: FolderPaths,
  target: string,
  srt: string,
  keepRoot: 'none' | 'chinese',
  clock: Clock,
): Promise<void> {
  await overwrite(target, srt, clock);
  await removeIntermediateSubtitles(paths, clock);
  await removeConflictingRootSubtitles(paths, keepRoot, clock);
}
