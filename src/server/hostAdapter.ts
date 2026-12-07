import { createSystemDesktopShell } from './desktopShell.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';
import { probeFfmpeg, probeYtDlp, type BinaryVersionResult } from './managedBinaries.js';
import { isRecord } from '../shared/guards.js';

export interface HostAdapter {
  checkYtDlp(customPath?: string): Promise<BinaryVersionResult>;
  checkFfmpeg(customPath?: string): Promise<BinaryVersionResult>;
  fetchLatestYtDlpRelease(): Promise<string | null>;
  pickFolder(initialDir?: string): Promise<string | null>;
  openFolder(folderPath: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
}

const YT_DLP_LATEST_RELEASE_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const YT_DLP_LATEST_RELEASE_TIMEOUT_MS = 3000;

export interface YtDlpLatestReleaseSource {
  url?: string;
  timeoutMs?: number;
}

async function fetchLatestYtDlpRelease(source: YtDlpLatestReleaseSource): Promise<string | null> {
  try {
    const response = await fetch(source.url ?? YT_DLP_LATEST_RELEASE_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BiReel' },
      signal: AbortSignal.timeout(source.timeoutMs ?? YT_DLP_LATEST_RELEASE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isRecord(body) && typeof body.tag_name === 'string' && body.tag_name.trim() ? body.tag_name.trim() : null;
  } catch {
    return null;
  }
}

export interface SystemHostAdapterOptions {
  hostPlatform?: HostPlatform;
  ytDlpLatestRelease?: YtDlpLatestReleaseSource;
}

export function createSystemHostAdapter(options: SystemHostAdapterOptions = {}): HostAdapter {
  const host = options.hostPlatform ?? currentHostPlatform();
  const desktopShell = createSystemDesktopShell(host);
  return {
    checkYtDlp(customPath?: string): Promise<BinaryVersionResult> {
      return probeYtDlp(host, customPath);
    },

    checkFfmpeg(customPath?: string): Promise<BinaryVersionResult> {
      return probeFfmpeg(host, customPath);
    },

    fetchLatestYtDlpRelease(): Promise<string | null> {
      return fetchLatestYtDlpRelease(options.ytDlpLatestRelease ?? {});
    },

    pickFolder: (initialDir) => desktopShell.pickFolder(initialDir),
    openFolder: (folderPath) => desktopShell.openFolder(folderPath),
    openBrowser: (url) => desktopShell.openBrowser(url),
  };
}
