import fs from 'node:fs/promises';
import type { Clock } from '../clock.js';
import type { FolderPaths } from './naming.js';
import { overwrite, removeWithRetry } from './removal.js';

export async function writeBilingual(paths: FolderPaths, ass: string, clock: Clock): Promise<string> {
  await fs.mkdir(paths.videoFolder, { recursive: true });
  await overwrite(paths.bilingualSubtitle, ass, clock);
  await removeWithRetry(paths.chineseSubtitle, clock);
  return paths.bilingualSubtitle;
}

export const MISSING_SOURCE_SUBTITLE = '未找到原始 Source Subtitle 文件，请重新下载后再试。';

export async function readSourceSubtitle(sourceSubtitlePath: string | null): Promise<string> {
  if (!sourceSubtitlePath) {
    throw new Error(MISSING_SOURCE_SUBTITLE);
  }
  return fs.readFile(sourceSubtitlePath, 'utf8');
}

export async function hasSourceSubtitle(sourceSubtitlePath: string | null): Promise<boolean> {
  if (!sourceSubtitlePath) {
    return false;
  }
  try {
    const stat = await fs.stat(sourceSubtitlePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export async function folderExists(paths: FolderPaths): Promise<boolean> {
  try {
    return (await fs.stat(paths.videoFolder)).isDirectory();
  } catch {
    return false;
  }
}
