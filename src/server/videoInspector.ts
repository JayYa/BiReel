import type {
  SourceVideo,
  SubtitleOrigin,
  SubtitleTrack,
  VideoQuality,
} from '../shared/types.js';
import {
  isJsChallengeFailure,
  JS_CHALLENGE_FAILURE_MESSAGE,
  JS_CHALLENGE_UPGRADE_HINT,
} from './jsChallenge.js';
import { SyncedCookiesMissingError } from './syncedCookies.js';

export interface NormalizedYouTubeUrl {
  videoId: string;
  canonicalUrl: string;
  originalUrl: string;
  strippedPlaylist: boolean;
}

export class VideoInspectError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = 'VIDEO_INSPECT_ERROR') {
    super(message);
    this.name = 'VideoInspectError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_WATCH_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);
const YOUTU_BE_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
const SCHEMELESS_YOUTUBE_RE = /^(?:(?:www|m|music)\.)?youtube\.com\/|^(?:www\.)?youtu\.be\//i;
const CHINESE_LANGUAGE_RE = /^(?:zh|cmn|yue)(?:[-_].*)?$/i;

const LANGUAGE_LABELS: Record<string, string> = {
  'zh-hans': '简体中文',
  'zh-cn': '简体中文',
  'zh-sg': '简体中文',
  'zh-hant': '繁体中文',
  'zh-tw': '繁体中文',
  'zh-hk': '繁体中文（香港）',
  'zh-mo': '繁体中文（澳门）',
  zh: '中文',
  en: '英语',
  'en-us': '英语（美国）',
  'en-gb': '英语（英国）',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
  pt: '葡萄牙语',
  'pt-br': '葡萄牙语（巴西）',
  ru: '俄语',
  it: '意大利语',
  ar: '阿拉伯语',
  hi: '印地语',
  vi: '越南语',
  th: '泰语',
  id: '印尼语',
  nl: '荷兰语',
  pl: '波兰语',
  tr: '土耳其语',
  uk: '乌克兰语',
};

interface RawYtDlpFormat {
  format_id?: unknown;
  ext?: unknown;
  protocol?: unknown;
  format_note?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  height?: unknown;
  width?: unknown;
  fps?: unknown;
  filesize?: unknown;
  filesize_approx?: unknown;
  tbr?: unknown;
  vbr?: unknown;
  abr?: unknown;
}

interface RawYtDlpSubtitleEntry {
  ext?: unknown;
  url?: unknown;
  name?: unknown;
}

interface RawYtDlpThumbnail {
  url?: unknown;
  width?: unknown;
  height?: unknown;
  preference?: unknown;
}

interface RawYtDlpMetadata {
  id?: unknown;
  title?: unknown;
  fulltitle?: unknown;
  channel?: unknown;
  uploader?: unknown;
  thumbnail?: unknown;
  thumbnails?: unknown;
  duration?: unknown;
  language?: unknown;
  formats?: unknown;
  subtitles?: unknown;
  automatic_captions?: unknown;
}

export function normalizeYouTubeUrl(rawInput: string): NormalizedYouTubeUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new VideoInspectError('请输入 YouTube 视频链接', 400, 'EMPTY_URL');
  }

  const candidate = SCHEMELESS_YOUTUBE_RE.test(trimmed) ? `https://${trimmed}` : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new VideoInspectError(
      '链接格式无效，请输入有效的 YouTube 单个视频链接',
      400,
      'INVALID_URL',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new VideoInspectError(
      '仅支持 http:// 或 https:// 协议的 YouTube 视频链接',
      400,
      'INVALID_PROTOCOL',
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  const isYoutubeHost = YOUTUBE_WATCH_HOSTS.has(hostname);
  const isShortHost = YOUTU_BE_HOSTS.has(hostname);

  if (!isYoutubeHost && !isShortHost) {
    throw new VideoInspectError(
      '仅支持 YouTube 单个视频链接（支持 youtube.com/watch、youtu.be 与 Shorts）',
      400,
      'UNSUPPORTED_HOST',
    );
  }

  const strippedPlaylist = parsed.searchParams.has('list');
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  let videoId: string | null = null;

  if (isShortHost) {
    videoId = segments[0] ?? null;
  } else {
    const first = segments[0]?.toLowerCase() ?? '';
    if (first === 'playlist') {
      throw new VideoInspectError(
        '暂不支持播放列表链接，请粘贴单个 YouTube 视频链接',
        400,
        'PLAYLIST_NOT_SUPPORTED',
      );
    }
    if (first === 'watch') {
      videoId = parsed.searchParams.get('v');
    } else if (first === 'shorts') {
      videoId = segments[1] ?? null;
    }
  }

  if (!videoId || !YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    throw new VideoInspectError(
      '未在链接中找到有效的 YouTube 视频 ID，请粘贴单个视频链接（watch、youtu.be 或 Shorts）',
      400,
      'INVALID_VIDEO_ID',
    );
  }

  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: trimmed,
    strippedPlaylist,
  };
}

export function isChineseSubtitleLanguage(languageCode: string): boolean {
  return CHINESE_LANGUAGE_RE.test(languageCode.trim());
}

export function formatDuration(durationSeconds: number | null): string {
  if (durationSeconds === null || !Number.isFinite(durationSeconds) || durationSeconds < 0) {
    return '未知时长';
  }
  const total = Math.floor(durationSeconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  const KB = 1024;
  const MB = 1024 * 1024;
  const GB = 1024 * 1024 * 1024;
  if (bytes >= GB) {
    return `约 ${(bytes / GB).toFixed(2)} GB`;
  }
  if (bytes >= MB) {
    return `约 ${(bytes / MB).toFixed(1)} MB`;
  }
  return `约 ${Math.max(1, Math.round(bytes / KB))} KB`;
}

export function selectDefaultQualityHeight(qualities: VideoQuality[]): number | null {
  if (qualities.length === 0) {
    return null;
  }
  if (qualities.some((q) => q.height === 1080)) {
    return 1080;
  }
  const notHigherThan1080 = qualities
    .filter((q) => q.height <= 1080)
    .sort((a, b) => b.height - a.height);
  if (notHigherThan1080.length > 0) {
    return notHigherThan1080[0]!.height;
  }
  const ascending = [...qualities].sort((a, b) => a.height - b.height);
  return ascending[0]!.height;
}

function asPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function estimateStreamSize(format: RawYtDlpFormat, durationSeconds: number | null): number | null {
  const exact = asPositiveNumber(format.filesize);
  if (exact !== null) {
    return Math.round(exact);
  }
  const approx = asPositiveNumber(format.filesize_approx);
  if (approx !== null) {
    return Math.round(approx);
  }
  if (durationSeconds !== null && durationSeconds > 0) {
    const bitrateKbps =
      asPositiveNumber(format.tbr) ?? asPositiveNumber(format.vbr) ?? asPositiveNumber(format.abr);
    if (bitrateKbps !== null) {
      return Math.round(((bitrateKbps * 1000) / 8) * durationSeconds);
    }
  }
  return null;
}

function isStoryboardFormat(format: RawYtDlpFormat): boolean {
  const ext = typeof format.ext === 'string' ? format.ext.toLowerCase() : '';
  const protocol = typeof format.protocol === 'string' ? format.protocol.toLowerCase() : '';
  const note = typeof format.format_note === 'string' ? format.format_note.toLowerCase() : '';
  return ext === 'mhtml' || protocol === 'mhtml' || note.includes('storyboard');
}

function extractQualities(
  rawFormats: unknown,
  durationSeconds: number | null,
): VideoQuality[] {
  if (!Array.isArray(rawFormats)) {
    return [];
  }
  const formats = rawFormats.filter(
    (entry): entry is RawYtDlpFormat => Boolean(entry) && typeof entry === 'object',
  );

  let bestAudioBitrate = -1;
  let bestAudioSize: number | null = null;
  for (const format of formats) {
    const isAudioOnly =
      format.vcodec === 'none' &&
      typeof format.acodec === 'string' &&
      format.acodec.trim().length > 0 &&
      format.acodec !== 'none';
    if (!isAudioOnly) {
      continue;
    }
    const bitrate = asPositiveNumber(format.abr) ?? asPositiveNumber(format.tbr) ?? 0;
    const size = estimateStreamSize(format, durationSeconds);
    if (
      bitrate > bestAudioBitrate ||
      (bitrate === bestAudioBitrate && (size ?? 0) > (bestAudioSize ?? 0))
    ) {
      bestAudioBitrate = bitrate;
      bestAudioSize = size;
    }
  }

  interface QualityCandidate {
    height: number;
    fps: number | null;
    estimatedSizeBytes: number | null;
    bitrate: number;
  }

  const byHeight = new Map<number, QualityCandidate>();

  for (const format of formats) {
    if (isStoryboardFormat(format)) {
      continue;
    }
    if (format.vcodec === 'none') {
      continue;
    }
    const rawHeight = asPositiveNumber(format.height);
    if (rawHeight === null) {
      continue;
    }
    const height = Math.round(rawHeight);
    const rawFps = asPositiveNumber(format.fps);
    const fps = rawFps !== null ? Math.round(rawFps) : null;
    const isVideoOnly =
      typeof format.acodec !== 'string' ||
      format.acodec.trim().length === 0 ||
      format.acodec === 'none';
    const videoSize = estimateStreamSize(format, durationSeconds);
    const estimatedSizeBytes =
      videoSize !== null
        ? isVideoOnly && bestAudioSize !== null
          ? videoSize + bestAudioSize
          : videoSize
        : null;
    const bitrate = asPositiveNumber(format.tbr) ?? asPositiveNumber(format.vbr) ?? 0;

    const existing = byHeight.get(height);
    const shouldReplace =
      !existing ||
      (fps ?? 0) > (existing.fps ?? 0) ||
      ((fps ?? 0) === (existing.fps ?? 0) &&
        ((estimatedSizeBytes !== null && existing.estimatedSizeBytes === null) ||
          (bitrate > existing.bitrate) ||
          (bitrate === existing.bitrate &&
            (estimatedSizeBytes ?? 0) > (existing.estimatedSizeBytes ?? 0))));

    if (shouldReplace) {
      byHeight.set(height, {
        height,
        fps,
        estimatedSizeBytes,
        bitrate,
      });
    }
  }

  return Array.from(byHeight.values())
    .sort((a, b) => b.height - a.height)
    .map((candidate) => ({
      height: candidate.height,
      label: `${candidate.height}p`,
      fps: candidate.fps,
      estimatedSizeBytes: candidate.estimatedSizeBytes,
      estimatedSizeText: formatFileSize(candidate.estimatedSizeBytes),
    }));
}

function formatSubtitleLanguageName(languageCode: string, rawName?: string): string {
  const normalized = languageCode.trim().toLowerCase().replace(/_/g, '-');
  const withoutOrig = normalized.endsWith('-orig') ? normalized.slice(0, -5) : normalized;
  const baseCode = withoutOrig.split('-')[0] ?? withoutOrig;

  const friendly =
    LANGUAGE_LABELS[withoutOrig] ??
    LANGUAGE_LABELS[baseCode] ??
    (rawName && rawName.trim().length > 0 ? rawName.trim() : null);

  if (!friendly) {
    return languageCode;
  }
  return `${friendly} (${languageCode})`;
}

function baseLanguageTag(code: string): string {
  const normalized = code.trim().toLowerCase().replace(/_/g, '-');
  const withoutOrig = normalized.endsWith('-orig') ? normalized.slice(0, -5) : normalized;
  return withoutOrig.split('-')[0] ?? withoutOrig;
}

function subtitleLanguagePriority(
  languageCode: string,
  videoLanguage: string | null,
): number {
  const normalized = languageCode.trim().toLowerCase().replace(/_/g, '-');
  const isOrig = normalized.endsWith('-orig');
  const withoutOrig = isOrig ? normalized.slice(0, -5) : normalized;
  const base = baseLanguageTag(languageCode);
  const videoNorm = videoLanguage ? videoLanguage.trim().toLowerCase().replace(/_/g, '-') : null;
  const videoBase = videoNorm ? baseLanguageTag(videoNorm) : null;

  if (videoNorm) {
    if (normalized === `${videoNorm}-orig` || normalized === videoNorm) {
      return 0;
    }
    if (videoBase && base === videoBase) {
      return isOrig ? 1 : 2;
    }
  }
  if (isOrig) {
    return 3;
  }
  if (withoutOrig === 'en') {
    return 4;
  }
  if (base === 'en') {
    return 5;
  }
  if (withoutOrig === 'zh-hans' || withoutOrig === 'zh-cn' || withoutOrig === 'zh') {
    return 6;
  }
  if (isChineseSubtitleLanguage(languageCode)) {
    return 7;
  }
  return 10;
}

function collectSubtitleMap(
  source: unknown,
  origin: SubtitleOrigin,
): SubtitleTrack[] {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return [];
  }
  const tracks: SubtitleTrack[] = [];
  for (const [languageCode, entries] of Object.entries(source as Record<string, unknown>)) {
    if (languageCode.trim().toLowerCase() === 'live_chat') {
      continue;
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      continue;
    }
    const firstValid = entries.find(
      (entry): entry is RawYtDlpSubtitleEntry => Boolean(entry) && typeof entry === 'object',
    );
    const rawName = typeof firstValid?.name === 'string' ? firstValid.name : undefined;
    tracks.push({
      id: `${origin}:${languageCode}`,
      languageCode,
      languageName: formatSubtitleLanguageName(languageCode, rawName),
      origin,
      isChinese: isChineseSubtitleLanguage(languageCode),
    });
  }
  return tracks;
}

function extractSubtitleTracks(
  subtitles: unknown,
  automaticCaptions: unknown,
  videoLanguage: string | null,
): SubtitleTrack[] {
  const manualTracks = collectSubtitleMap(subtitles, 'manual');
  const autoTracks = collectSubtitleMap(automaticCaptions, 'auto');

  const compareWithinOrigin = (a: SubtitleTrack, b: SubtitleTrack): number => {
    const priorityDiff =
      subtitleLanguagePriority(a.languageCode, videoLanguage) -
      subtitleLanguagePriority(b.languageCode, videoLanguage);
    if (priorityDiff !== 0) {
      return priorityDiff;
    }
    return a.languageCode.localeCompare(b.languageCode);
  };

  manualTracks.sort(compareWithinOrigin);
  autoTracks.sort(compareWithinOrigin);

  return [...manualTracks, ...autoTracks];
}

function pickThumbnailUrl(raw: RawYtDlpMetadata): string | null {
  if (typeof raw.thumbnail === 'string' && raw.thumbnail.trim().length > 0) {
    return raw.thumbnail.trim();
  }
  if (Array.isArray(raw.thumbnails)) {
    const valid = raw.thumbnails
      .filter(
        (item): item is RawYtDlpThumbnail =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as RawYtDlpThumbnail).url === 'string' &&
          ((item as RawYtDlpThumbnail).url as string).trim().length > 0,
      )
      .sort((a, b) => (asPositiveNumber(b.width) ?? 0) - (asPositiveNumber(a.width) ?? 0));
    if (valid[0]?.url && typeof valid[0].url === 'string') {
      return valid[0].url.trim();
    }
  }
  return null;
}

export function parseYtDlpMetadata(
  rawStdout: string,
  normalized: NormalizedYouTubeUrl,
): SourceVideo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStdout);
  } catch {
    throw new VideoInspectError(
      '解析 yt-dlp 返回的视频信息失败，请稍后重试或升级 yt-dlp',
      502,
      'INVALID_METADATA',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VideoInspectError(
      'yt-dlp 返回的视频元数据格式异常，请稍后重试',
      502,
      'INVALID_METADATA',
    );
  }

  const raw = parsed as RawYtDlpMetadata;
  const videoId =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : normalized.videoId;
  const title =
    (typeof raw.title === 'string' && raw.title.trim()) ||
    (typeof raw.fulltitle === 'string' && raw.fulltitle.trim()) ||
    `YouTube 视频 (${videoId})`;
  const channel =
    (typeof raw.channel === 'string' && raw.channel.trim()) ||
    (typeof raw.uploader === 'string' && raw.uploader.trim()) ||
    null;
  const durationSeconds =
    typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration >= 0
      ? raw.duration
      : null;
  const videoLanguage =
    typeof raw.language === 'string' && raw.language.trim().length > 0 ? raw.language.trim() : null;

  const qualities = extractQualities(raw.formats, durationSeconds);
  const defaultQualityHeight = selectDefaultQualityHeight(qualities);
  const subtitleTracks = extractSubtitleTracks(
    raw.subtitles,
    raw.automatic_captions,
    videoLanguage,
  );
  const defaultSubtitleTrackId = subtitleTracks[0]?.id ?? null;

  return {
    videoId,
    canonicalUrl: normalized.canonicalUrl,
    originalUrl: normalized.originalUrl,
    strippedPlaylist: normalized.strippedPlaylist,
    title,
    channel,
    thumbnailUrl: pickThumbnailUrl(raw),
    durationSeconds,
    durationText: formatDuration(durationSeconds),
    qualities,
    defaultQualityHeight,
    subtitleTracks,
    defaultSubtitleTrackId,
  };
}

export function formatYtDlpInspectError(err: unknown): VideoInspectError {
  if (err instanceof VideoInspectError) {
    return err;
  }
  if (err instanceof SyncedCookiesMissingError) {
    return new VideoInspectError(err.message, 409, 'SYNCED_COOKIES_MISSING');
  }
  const record =
    err && typeof err === 'object'
      ? (err as { code?: unknown; stderr?: unknown; message?: unknown })
      : null;
  const rawDetail =
    (typeof record?.stderr === 'string' && record.stderr.trim()) ||
    (typeof record?.message === 'string' && record.message.trim()) ||
    String(err);
  const lower = rawDetail.toLowerCase();

  if (record?.code === 'ENOENT' || lower.includes('enoent')) {
    return new VideoInspectError(
      '未检测到 yt-dlp，请先前往「设置」页检查环境或填写自定义 yt-dlp 路径',
      502,
      'YTDLP_NOT_FOUND',
    );
  }
  if (
    lower.includes('sign in to confirm') ||
    lower.includes('not a bot') ||
    lower.includes('use --cookies') ||
    lower.includes('cookies-from-browser') ||
    lower.includes('could not copy chrome cookie database')
  ) {
    return new VideoInspectError(
      'YouTube 需要登录态校验（或浏览器 Cookie 文件被占用），请前往「设置」页将 Cookie Source 设为「扩展同步」并完成同步后重试',
      502,
      'COOKIES_REQUIRED',
    );
  }
  if (isJsChallengeFailure(rawDetail)) {
    return new VideoInspectError(
      `${JS_CHALLENGE_FAILURE_MESSAGE}。${JS_CHALLENGE_UPGRADE_HINT}`,
      502,
      'JS_CHALLENGE_UNSOLVED',
    );
  }
  if (
    lower.includes('private video') ||
    lower.includes('video unavailable') ||
    lower.includes('this video has been removed') ||
    lower.includes('members-only')
  ) {
    return new VideoInspectError(
      '无法访问该视频（可能为私享视频、会员专享、已删除或受地区限制）',
      502,
      'VIDEO_UNAVAILABLE',
    );
  }
  return new VideoInspectError(`解析视频失败：${rawDetail}`, 502, 'YTDLP_INSPECT_FAILED');
}
