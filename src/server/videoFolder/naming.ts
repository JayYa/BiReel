import path from 'node:path';
import type { VideoFolderLocation } from '../../shared/jobLifecycle.js';

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ILLEGAL_FILENAME_CHARS_RE = /[\p{Cc}<>:"/\\|?*]+/gu;
const MAX_BASE_FILENAME_LENGTH = 80;

function stripIllegal(raw: string): string {
  return raw
    .replace(ILLEGAL_FILENAME_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
}

function sanitizePortableFileName(rawTitle: string, fallback: string): string {
  const fallbackCleaned = stripIllegal(fallback) || 'YouTube Video';
  let candidate = stripIllegal(rawTitle) || fallbackCleaned;

  if (candidate.length > MAX_BASE_FILENAME_LENGTH) {
    candidate = candidate.slice(0, MAX_BASE_FILENAME_LENGTH).replace(/[.\s]+$/g, '');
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

export function safeVideoIdOf(videoId: string): string {
  return videoId.trim().replace(/[^A-Za-z0-9_-]/g, '') || 'video';
}

export interface VideoIdentity {
  title: string;
  videoId: string;
}

export function locateVideoFolder(downloadDir: string, video: VideoIdentity): VideoFolderLocation {
  const safeVideoId = safeVideoIdOf(video.videoId);
  const baseFileName = sanitizePortableFileName(video.title, safeVideoId);
  return {
    videoFolder: path.join(path.resolve(downloadDir), `${baseFileName} [${safeVideoId}]`),
    baseFileName,
  };
}

export interface FolderPaths {
  safeVideoId: string;
  videoFolder: string;
  baseFileName: string;
  sourceDir: string;
  chineseSubtitle: string;
  bilingualSubtitle: string;
  exportVideo: string;
}

export function pathsOf(location: VideoFolderLocation, videoId: string): FolderPaths {
  const { videoFolder, baseFileName } = location;
  return {
    videoFolder,
    baseFileName,
    safeVideoId: safeVideoIdOf(videoId),
    sourceDir: path.join(videoFolder, 'source'),
    chineseSubtitle: path.join(videoFolder, `${baseFileName}.srt`),
    exportVideo: path.join(videoFolder, baseFileName + '.export.mp4'),
    bilingualSubtitle: path.join(videoFolder, `${baseFileName}.ass`),
  };
}

export function sourceSubtitlePathOf(paths: FolderPaths, languageCode: string): string {
  return path.join(paths.sourceDir, `${paths.baseFileName}.${sanitizeLanguageTag(languageCode)}.srt`);
}
