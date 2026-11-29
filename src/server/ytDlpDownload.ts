import type { JobDownloadProgress, SubtitleTrack } from '../shared/types.js';
import {
  isJsChallengeFailure,
  JS_CHALLENGE_FAILURE_MESSAGE,
  JS_CHALLENGE_UPGRADE_HINT,
} from './jsChallenge.js';

export const MP4_INCOMPATIBLE_PATTERNS: readonly RegExp[] = [
  /could not write header/i,
  /codec not currently supported in container/i,
  /not supported in mp4/i,
  /tag .* incompatible with output codec/i,
  /muxer does not support/i,
];

export function emptyDownloadProgress(): JobDownloadProgress {
  return {
    percent: null,
    speedText: null,
    totalSizeText: null,
    downloadedText: null,
    etaText: null,
  };
}

export function formatYtDlpDownloadError(stderr: string, stdout: string, fallback?: string): string {
  const raw = stderr.trim() || stdout.trim() || fallback || '未知错误';
  const lower = raw.toLowerCase();

  if (lower.includes('enoent') || lower.includes('未找到可执行文件')) {
    return '未检测到 yt-dlp 或 ffmpeg，请前往「设置」页检查环境体检或配置自定义路径。';
  }
  if (
    lower.includes('sign in to confirm') ||
    lower.includes('not a bot') ||
    lower.includes('cookies-from-browser') ||
    lower.includes('could not copy')
  ) {
    return 'YouTube 触发登录/人机校验（或浏览器 Cookies 被占用），请前往「设置」页将 Cookie Source 设为「扩展同步」并完成同步后重试。';
  }
  if (isJsChallengeFailure(raw)) {
    return `${JS_CHALLENGE_FAILURE_MESSAGE}，无法下载。${JS_CHALLENGE_UPGRADE_HINT}`;
  }
  if (lower.includes('ffmpeg is not installed') || lower.includes('ffmpeg not found')) {
    return '未检测到 ffmpeg，无法完成无损封装。请前往「设置」页按指引安装 ffmpeg 或填写自定义路径。';
  }

  const errorLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const highlighted =
    errorLines.find((line) => /^error:/i.test(line)) ?? errorLines[errorLines.length - 1] ?? raw;

  return `下载失败：${highlighted.slice(0, 400)}`;
}

export function buildDownloadArgs(params: {
  canonicalUrl: string;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
  outputTemplate: string;
  mergeOutputFormat: string;
}): string[] {
  const { canonicalUrl, qualityHeight, subtitleTrack, outputTemplate, mergeOutputFormat } = params;
  const formatSelector = `bv*[height<=${qualityHeight}]+ba/b[height<=${qualityHeight}]/bv*+ba/b`;
  const args: string[] = [
    '--no-playlist',
    '--newline',
    '--force-overwrites',
    '-f',
    formatSelector,
    '--merge-output-format',
    mergeOutputFormat,
    '-o',
    outputTemplate,
  ];

  if (subtitleTrack) {
    args.push(subtitleTrack.origin === 'manual' ? '--write-subs' : '--write-auto-subs');
    args.push('--sub-langs', subtitleTrack.languageCode);
    args.push('--sub-format', 'srt/vtt/best');
  }

  args.push('--', canonicalUrl);
  return args;
}
