import type { CookieSource, SubtitleTrack } from '../../shared/types.js';

export function jsRuntimeArgs(nodeExecutable: string): string[] {
  return ['--js-runtimes', `node:${nodeExecutable}`];
}

export function inspectArgv(options: {
  url: string;
  nodeExecutable: string;
  cookieArgs: readonly string[];
}): string[] {
  return [
    ...jsRuntimeArgs(options.nodeExecutable),
    '--no-playlist',
    '--dump-single-json',
    '--no-warnings',
    ...options.cookieArgs,
    '--',
    options.url,
  ];
}

export const YOUTUBE_COOKIE_TEST_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

export function cookieTestArgv(options: {
  nodeExecutable: string;
  cookieArgs: readonly string[];
}): string[] {
  return [
    ...jsRuntimeArgs(options.nodeExecutable),
    '--no-playlist',
    '--skip-download',
    '--no-warnings',
    '--print',
    'id',
    ...options.cookieArgs,
    '--',
    YOUTUBE_COOKIE_TEST_URL,
  ];
}

export function cookieArgs(cookieSource: CookieSource, syncedCookiesFile: string): string[] {
  if (cookieSource.mode === 'browser') {
    return ['--cookies-from-browser', cookieSource.browser];
  }
  if (cookieSource.mode === 'extension') {
    return ['--cookies', syncedCookiesFile];
  }
  return [];
}

export function downloadArgv(options: {
  url: string;
  qualityHeight: number;
  subtitleTrack: SubtitleTrack | null;
  outputTemplate: string;
  mergeOutputFormat: string;
  nodeExecutable: string;
  ffmpegLocation: string | undefined;
  cookieArgs: readonly string[];
}): string[] {
  const { qualityHeight: height, subtitleTrack } = options;
  return [
    ...jsRuntimeArgs(options.nodeExecutable),
    ...(options.ffmpegLocation ? ['--ffmpeg-location', options.ffmpegLocation] : []),
    ...options.cookieArgs,
    '--no-playlist',
    '--newline',
    '--force-overwrites',
    '-f',
    `bv*[height<=${height}]+ba/b[height<=${height}]/bv*+ba/b`,
    '--merge-output-format',
    options.mergeOutputFormat,
    '-o',
    options.outputTemplate,
    ...(subtitleTrack
      ? [
          subtitleTrack.origin === 'manual' ? '--write-subs' : '--write-auto-subs',
          '--sub-langs',
          subtitleTrack.languageCode,
          '--sub-format',
          'srt/vtt/best',
        ]
      : []),
    '--',
    options.url,
  ];
}
