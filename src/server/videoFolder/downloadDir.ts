import fs from 'node:fs/promises';
import path from 'node:path';
import type { DownloadDirCheck } from '../../shared/jobLifecycle.js';
import { isErrnoCode } from '../errno.js';

function invalidDir(message: string): DownloadDirCheck {
  return { ok: false, message };
}

export async function prepareDownloadDir(rawDir: string): Promise<DownloadDirCheck> {
  const trimmed = typeof rawDir === 'string' ? rawDir.trim() : '';
  if (!trimmed) {
    return invalidDir('尚未配置默认下载路径，请先前往「设置」页选择有效的默认下载目录。');
  }
  if (!path.isAbsolute(trimmed)) {
    return invalidDir('默认下载路径不是有效的绝对路径，请前往「设置」页重新选择默认下载目录。');
  }

  try {
    const stat = await fs.stat(trimmed);
    if (!stat.isDirectory()) {
      return invalidDir(`默认下载路径指向的不是文件夹（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
    }
    return { ok: true, path: trimmed };
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT')) {
      return invalidDir(`无法访问默认下载路径（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
    }
  }

  try {
    await fs.mkdir(trimmed, { recursive: true });
    return { ok: true, path: trimmed };
  } catch {
    return invalidDir(`无法创建默认下载目录（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`);
  }
}
