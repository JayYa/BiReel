import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { HostPlatform } from '../hostPlatform.js';

export function resolveDefaultDataDir(host: HostPlatform): string {
  const override = host.env.BIREEL_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  if (host.platform === 'win32') {
    const appData = host.env.APPDATA?.trim() || path.join(host.homedir, 'AppData', 'Roaming');
    return path.join(appData, 'BiReel');
  }
  if (host.platform === 'darwin') {
    return path.join(host.homedir, 'Library', 'Application Support', 'BiReel');
  }
  return path.join(resolveXdgConfigHome(host), 'BiReel');
}

function resolveXdgConfigHome(host: HostPlatform): string {
  const configHome = host.env.XDG_CONFIG_HOME?.trim();
  if (configHome && path.isAbsolute(configHome)) {
    return configHome;
  }
  return path.join(host.homedir, '.config');
}

export function resolveDefaultDownloadDir(host: HostPlatform): string {
  const downloads =
    (host.platform === 'linux' ? readXdgDownloadDir(host) : undefined) ?? path.join(host.homedir, 'Downloads');
  return path.join(downloads, 'BiReel');
}

function readXdgDownloadDir(host: HostPlatform): string | undefined {
  let content: string;
  try {
    content = readFileSync(path.join(resolveXdgConfigHome(host), 'user-dirs.dirs'), 'utf8');
  } catch {
    return undefined;
  }
  const match = /^[ \t]*XDG_DOWNLOAD_DIR="([^"]*)"[ \t]*$/m.exec(content);
  const value = match?.[1];
  if (!value) {
    return undefined;
  }
  if (value.startsWith('$HOME/')) {
    const relative = value.slice('$HOME/'.length);
    return relative ? path.join(host.homedir, relative) : undefined;
  }
  return path.isAbsolute(value) ? value : undefined;
}
