import fs from 'node:fs/promises';
import path from 'node:path';
import type { Clock } from '../clock.js';
import { describeFsError, isErrnoCode } from '../errno.js';
import type { FolderPaths } from './naming.js';
import { removeWithRetry } from './removal.js';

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
      if (stat.isFile() && (await removeWithRetry(targetPath, clock))) {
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

export async function cleanupPartials(paths: FolderPaths, clock: Clock): Promise<number> {
  if (!paths.videoFolder.trim()) {
    return 0;
  }
  const rootRemoved = await removePartFilesInDir(paths.videoFolder, clock);
  const sourceRemoved = await removePartFilesInDir(paths.sourceDir, clock);
  return rootRemoved + sourceRemoved;
}
