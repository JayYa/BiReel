import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { DownloadDirCheck } from '../../shared/jobLifecycle.js';
import { sleep, systemClock } from '../clock.js';
import { describeFsError, isErrnoCode, isWindowsLockError } from '../errno.js';
import type { FolderPaths } from './naming.js';

export async function readChineseSubtitle(paths: FolderPaths, file: string, signal: AbortSignal) {
  if (!path.isAbsolute(paths.videoFolder) || file !== paths.chineseSubtitle) throw Error('中文字幕路径无效。');
  return fs.readFile(file, { encoding: 'utf8', signal });
}

export async function withTemporaryAss<T>(
  paths: FolderPaths,
  content: string,
  signal: AbortSignal,
  burn: (file: string) => Promise<T>,
) {
  const temp = path.join(paths.videoFolder, '.' + randomUUID() + '.tmp.ass');
  const handle = await fs.open(temp, 'wx');
  try {
    try {
      await handle.writeFile(content, { signal });
    } finally {
      await handle.close();
    }
    return await burn(temp);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function invalidRoot(message: string): DownloadDirCheck {
  return { ok: false, message };
}

export async function prepareDownloadRoot(rawRoot: string): Promise<DownloadDirCheck> {
  const trimmed = rawRoot.trim();
  if (!trimmed) {
    return invalidRoot('尚未配置默认下载路径，请先前往「设置」页选择有效的默认下载目录。');
  }
  if (!path.isAbsolute(trimmed)) {
    return invalidRoot('默认下载路径不是有效的绝对路径，请前往「设置」页重新选择默认下载目录。');
  }

  try {
    const stat = await fs.stat(trimmed);
    if (!stat.isDirectory()) {
      return invalidRoot(`默认下载路径指向的不是文件夹（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
    }
    return { ok: true, path: trimmed };
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT')) {
      return invalidRoot(`无法访问默认下载路径（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
    }
  }

  try {
    await fs.mkdir(trimmed, { recursive: true });
    return { ok: true, path: trimmed };
  } catch {
    return invalidRoot(`无法创建默认下载目录（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
  }
}

export async function folderExists(paths: FolderPaths): Promise<boolean> {
  try {
    return (await fs.stat(paths.videoFolder)).isDirectory();
  } catch {
    return false;
  }
}

const MAX_REMOVE_ATTEMPTS = 5;

async function rmRetryingLocks(targetPath: string, recursive: boolean): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rm(targetPath, { force: true, recursive });
      return;
    } catch (err) {
      if (!isWindowsLockError(err) || attempt >= MAX_REMOVE_ATTEMPTS) {
        throw err;
      }
      await sleep(systemClock, 30 * attempt);
    }
  }
}

export async function removeWithRetry(targetPath: string): Promise<boolean> {
  try {
    await rmRetryingLocks(targetPath, false);
    return true;
  } catch {
    return false;
  }
}

export async function removeTreeWithRetry(targetPath: string): Promise<void> {
  await rmRetryingLocks(targetPath, true);
}

export async function overwrite(filePath: string, content: string): Promise<void> {
  await removeWithRetry(filePath);
  await fs.writeFile(filePath, content, 'utf8');
}

const YT_DLP_PART_FILE_RE = /\.part(?:-frag\d+)?$/i;

async function removePartFilesInDir(dirPath: string): Promise<number> {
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
      if (stat.isFile() && (await removeWithRetry(targetPath))) {
        removedCount += 1;
      }
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT', 'EACCES', 'EPERM')) {
        console.warn(`[BiReel] 清理临时下载文件失败：${targetPath}（${describeFsError(err)}）`);
      }
    }
  }
  return removedCount;
}

export async function cleanupPartials(paths: FolderPaths): Promise<number> {
  if (!paths.videoFolder.trim()) {
    return 0;
  }
  const rootRemoved = await removePartFilesInDir(paths.videoFolder);
  const sourceRemoved = await removePartFilesInDir(paths.sourceDir);
  return rootRemoved + sourceRemoved;
}

export class SourceSubtitleMissingError extends Error {
  constructor(sourceSubtitlePath: string | null) {
    super(`Source Subtitle not found: ${sourceSubtitlePath ?? '(none recorded)'}`);
    this.name = 'SourceSubtitleMissingError';
  }
}

export async function writeBilingual(paths: FolderPaths, ass: string): Promise<string> {
  await fs.mkdir(paths.videoFolder, { recursive: true });
  await overwrite(paths.bilingualSubtitle, ass);
  await removeWithRetry(paths.chineseSubtitle);
  return paths.bilingualSubtitle;
}

export async function readSourceSubtitle(sourceSubtitlePath: string | null): Promise<string> {
  if (!sourceSubtitlePath) {
    throw new SourceSubtitleMissingError(sourceSubtitlePath);
  }
  try {
    return await fs.readFile(sourceSubtitlePath, 'utf8');
  } catch (err) {
    if (isErrnoCode(err, 'ENOENT')) {
      throw new SourceSubtitleMissingError(sourceSubtitlePath);
    }
    throw err;
  }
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
