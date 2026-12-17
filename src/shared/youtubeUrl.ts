export interface NormalizedYouTubeUrl {
  videoId: string;
  canonicalUrl: string;
  originalUrl: string;
  strippedPlaylist: boolean;
}

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_WATCH_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const YOUTU_BE_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
const SCHEMELESS_YOUTUBE_RE = /^(?:(?:www|m|music)\.)?youtube\.com\/|^(?:www\.)?youtu\.be\//i;

export function normalizeYouTubeUrl(rawInput: string): NormalizedYouTubeUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('请输入 YouTube 视频链接');
  }

  const candidate = SCHEMELESS_YOUTUBE_RE.test(trimmed) ? `https://${trimmed}` : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('链接格式无效，请输入有效的 YouTube 单个视频链接');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http:// 或 https:// 协议的 YouTube 视频链接');
  }

  const hostname = parsed.hostname.toLowerCase();
  const isYoutubeHost = YOUTUBE_WATCH_HOSTS.has(hostname);
  const isShortHost = YOUTU_BE_HOSTS.has(hostname);

  if (!isYoutubeHost && !isShortHost) {
    throw new Error('仅支持 YouTube 单个视频链接（支持 youtube.com/watch、youtu.be 与 Shorts）');
  }

  const strippedPlaylist = parsed.searchParams.has('list');
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  let videoId: string | null = null;

  if (isShortHost) {
    videoId = segments[0] ?? null;
  } else {
    const first = segments[0]?.toLowerCase() ?? '';
    if (first === 'playlist') {
      throw new Error('暂不支持播放列表链接，请粘贴单个 YouTube 视频链接');
    }
    if (first === 'watch') {
      videoId = parsed.searchParams.get('v');
    } else if (first === 'shorts') {
      videoId = segments[1] ?? null;
    }
  }

  if (!videoId || !YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    throw new Error('未在链接中找到有效的 YouTube 视频 ID，请粘贴单个视频链接（watch、youtu.be 或 Shorts）');
  }

  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: trimmed,
    strippedPlaylist,
  };
}
