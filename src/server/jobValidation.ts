import fs from 'node:fs/promises';
import path from 'node:path';
import type { DownloadDirCheck } from '../shared/jobLifecycle.js';
import type { CreateJobRequest, SubtitleTrack } from '../shared/types.js';
import { isErrnoCode } from './errno.js';
import {
  isChineseSubtitleLanguage,
  normalizeYouTubeUrl,
  VideoInspectError,
} from './videoInspector.js';

export class JobValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'JOB_VALIDATION_ERROR') {
    super(message);
    this.name = 'JobValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function invalidDir(message: string): DownloadDirCheck {
  return { ok: false, message };
}

export async function checkDefaultDownloadDir(rawDir: string): Promise<DownloadDirCheck> {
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
      return invalidDir(
        `默认下载路径指向的不是文件夹（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`,
      );
    }
    return { ok: true, path: trimmed };
  } catch (err) {
    if (!isErrnoCode(err, 'ENOENT')) {
      return invalidDir(
        `无法访问默认下载路径（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`,
      );
    }
  }

  try {
    await fs.mkdir(trimmed, { recursive: true });
    return { ok: true, path: trimmed };
  } catch {
    return invalidDir(
      `无法创建默认下载目录（${trimmed}），请前往「设置」页重新选择有效的默认下载目录。`,
    );
  }
}

const SUBTITLE_LANGUAGE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

export function validateCreateJobInput(input: Partial<CreateJobRequest>): CreateJobRequest {
  if (!input || typeof input !== 'object' || !input.video || typeof input.video !== 'object') {
    throw new JobValidationError('缺少视频信息，请先解析 YouTube 链接后再开始下载。');
  }
  const video = input.video;
  if (typeof video.videoId !== 'string' || !video.videoId.trim()) {
    throw new JobValidationError('视频 ID 缺失，请重新解析链接。');
  }
  if (typeof video.canonicalUrl !== 'string' || !video.canonicalUrl.trim()) {
    throw new JobValidationError('视频链接缺失，请重新解析链接。');
  }

  let normalizedUrl;
  try {
    normalizedUrl = normalizeYouTubeUrl(video.canonicalUrl);
  } catch (err) {
    const message =
      err instanceof VideoInspectError
        ? err.message
        : '视频链接无效，请重新解析有效的 YouTube 单个视频链接。';
    throw new JobValidationError(message, 400, 'INVALID_VIDEO_URL');
  }

  if (typeof video.title !== 'string' || !video.title.trim()) {
    throw new JobValidationError('视频标题缺失，请重新解析链接。');
  }
  const qualityHeight = Number(input.qualityHeight);
  if (!Number.isFinite(qualityHeight) || qualityHeight <= 0) {
    throw new JobValidationError('请选择有效的视频清晰度。');
  }

  let subtitleTrack: SubtitleTrack | null = null;
  if (input.subtitleTrack !== null && input.subtitleTrack !== undefined) {
    const rawTrack = input.subtitleTrack;
    if (
      typeof rawTrack !== 'object' ||
      typeof rawTrack.languageCode !== 'string' ||
      !rawTrack.languageCode.trim() ||
      (rawTrack.origin !== 'manual' && rawTrack.origin !== 'auto')
    ) {
      throw new JobValidationError('字幕轨道参数无效，请重新选择字幕轨道。');
    }
    const languageCode = rawTrack.languageCode.trim();
    if (!SUBTITLE_LANGUAGE_CODE_RE.test(languageCode)) {
      throw new JobValidationError(
        '字幕语言代码格式无效，请重新选择字幕轨道。',
        400,
        'INVALID_SUBTITLE_TRACK',
      );
    }
    subtitleTrack = {
      id: typeof rawTrack.id === 'string' && rawTrack.id ? rawTrack.id : `${rawTrack.origin}:${languageCode}`,
      languageCode,
      languageName:
        typeof rawTrack.languageName === 'string' && rawTrack.languageName.trim()
          ? rawTrack.languageName.trim()
          : languageCode,
      origin: rawTrack.origin,
      isChinese: isChineseSubtitleLanguage(languageCode),
    };
  }

  return {
    video: {
      ...video,
      videoId: normalizedUrl.videoId,
      canonicalUrl: normalizedUrl.canonicalUrl,
    },
    qualityHeight: Math.round(qualityHeight),
    subtitleTrack,
  };
}

export async function isSourceSubtitleOnDisk(sourceSubtitlePath: string | null): Promise<boolean> {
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

export async function isVideoFolderOnDisk(videoFolder: string): Promise<boolean> {
  if (!videoFolder) {
    return false;
  }
  try {
    return (await fs.stat(videoFolder)).isDirectory();
  } catch {
    return false;
  }
}
