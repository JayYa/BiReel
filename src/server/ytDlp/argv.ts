import type { CookieSource } from '../../shared/types.js';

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
