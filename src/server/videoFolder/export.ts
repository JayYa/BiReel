import { renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { sleep, systemClock } from '../clock.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { rmRetryingLocks } from './files.js';
import { isErrnoCode, isWindowsLockError } from '../errno.js';
import { unsafe, VideoFolderError, isSameVideoFolderPath } from './deletion.js';
import { safeVideoIdOf, type FolderPaths } from './naming.js';

async function validFolder(dir: string) {
  return path.isAbsolute(dir) && path.resolve(dir) === dir && (await fs.lstat(dir)).isDirectory();
}
async function validInput(paths: FolderPaths, file: string | null) {
  if (!file || path.dirname(file) !== paths.videoFolder || isSameVideoFolderPath(file, paths.exportVideo)) return false;
  return isNonemptyRegularFile(file);
}

async function isNonemptyRegularFile(file: string) {
  try {
    const stat = await fs.lstat(file);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}
export async function checkExportInputs(paths: FolderPaths, source: string | null, subtitle: string | null) {
  if (!(await validFolder(paths.videoFolder).catch(() => false))) return { sourceOnDisk: false, subtitleOnDisk: false };
  return {
    sourceOnDisk: await validInput(paths, source),
    subtitleOnDisk:
      (subtitle === paths.chineseSubtitle || subtitle === paths.bilingualSubtitle) &&
      (await validInput(paths, subtitle)),
  };
}

export async function readChineseSubtitle(paths: FolderPaths, videoId: string, file: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await safeExportTarget(paths, videoId);
  if (file !== paths.chineseSubtitle || !(await validInput(paths, file))) throw unsafe('字幕路径无效，已阻止导出。');
  return fs.readFile(file, { encoding: 'utf8', signal });
}
export interface ExportRequest {
  videoId: string;
  sourceVideoPath: string;
  signal: AbortSignal;
  subtitle: null | { kind: 'bilingual'; path: string } | { kind: 'chinese'; path: string; assContent: string };
}
export type EncodeVideo = (input: { tempVideoPath: string; assPath: string | null }) => Promise<void>;
async function safeExportTarget(paths: FolderPaths, videoId: string) {
  const { videoFolder, baseFileName, exportVideo } = paths;
  if (
    !baseFileName ||
    path.dirname(exportVideo) !== videoFolder ||
    path.basename(videoFolder) !== baseFileName + ' [' + safeVideoIdOf(videoId) + ']'
  )
    throw unsafe('导出文件路径无效，已阻止操作。');
  if (!(await validFolder(videoFolder))) throw unsafe('视频文件夹不是常规目录，已阻止操作。');
  return exportVideo;
}

export async function removeExportedVideo(paths: FolderPaths, videoId: string) {
  if (!paths.videoFolder) return;
  try {
    await rmRetryingLocks(await safeExportTarget(paths, videoId), false);
  } catch (error) {
    if (error instanceof VideoFolderError) throw error;
    if (!isErrnoCode(error, 'ENOENT'))
      throw new VideoFolderError(
        'DELETE_FILES_FAILED',
        '删除导出视频失败：' + (Error.isError(error) ? error.message : String(error)),
      );
  }
}

async function withTemporaryAss(
  paths: FolderPaths,
  content: string,
  signal: AbortSignal,
  burn: (file: string) => Promise<void>,
) {
  const temp = path.join(paths.videoFolder, '.' + randomUUID() + '.tmp.ass');
  const handle = await fs.open(temp, 'wx');
  try {
    try {
      await handle.writeFile(content, { signal });
    } finally {
      await handle.close();
    }
    signal.throwIfAborted();
    return await burn(temp);
  } finally {
    await rmRetryingLocks(temp, false);
  }
}

export async function publishExport(
  paths: FolderPaths,
  { videoId, sourceVideoPath: source, signal, subtitle }: ExportRequest,
  encode: EncodeVideo,
) {
  signal.throwIfAborted();
  const target = await safeExportTarget(paths, videoId);
  if (!(await validInput(paths, source))) throw unsafe('源视频路径无效，已阻止导出。');
  if (
    subtitle &&
    (subtitle.path !== (subtitle.kind === 'chinese' ? paths.chineseSubtitle : paths.bilingualSubtitle) ||
      !(await validInput(paths, subtitle.path)))
  )
    throw unsafe('字幕路径无效，已阻止导出。');
  const temporary = /^\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp\.(mp4|ass)$/;
  for (const name of await fs.readdir(paths.videoFolder)) {
    if (temporary.test(name) && !isSameVideoFolderPath(path.join(paths.videoFolder, name), source))
      await rmRetryingLocks(path.join(paths.videoFolder, name), false);
  }
  const temp = path.join(paths.videoFolder, '.' + randomUUID() + '.tmp.mp4');
  try {
    signal.throwIfAborted();
    const burn = (assPath: string | null) => encode({ tempVideoPath: temp, assPath });
    if (subtitle?.kind === 'chinese') {
      await withTemporaryAss(paths, subtitle.assContent, signal, burn);
    } else await burn(subtitle?.path ?? null);
    signal.throwIfAborted();
    if (!(await isNonemptyRegularFile(temp))) throw Error('编码未生成有效的导出视频。');
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      try {
        renameSync(temp, target);
        return target;
      } catch (err) {
        if (attempt >= 5 || !isWindowsLockError(err)) throw err;
        await sleep(systemClock, 30 * attempt);
      }
    }
  } catch (err) {
    await rmRetryingLocks(temp, false);
    throw err;
  }
}
