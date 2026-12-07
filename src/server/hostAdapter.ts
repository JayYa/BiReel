import { createSystemDesktopShell } from './desktopShell.js';
import { currentHostPlatform, type HostPlatform } from './hostPlatform.js';

export interface HostAdapter {
  pickFolder(initialDir?: string): Promise<string | null>;
  openFolder(folderPath: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
}

export interface SystemHostAdapterOptions {
  hostPlatform?: HostPlatform;
}

export function createSystemHostAdapter(options: SystemHostAdapterOptions = {}): HostAdapter {
  const desktopShell = createSystemDesktopShell(options.hostPlatform ?? currentHostPlatform());
  return {
    pickFolder: (initialDir) => desktopShell.pickFolder(initialDir),
    openFolder: (folderPath) => desktopShell.openFolder(folderPath),
    openBrowser: (url) => desktopShell.openBrowser(url),
  };
}
