import type { DesktopShell } from '../../src/server/desktopShell.js';

export interface DesktopShellCalls {
  pickFolderInitialDirs: Array<string | undefined>;
  openedFolders: string[];
  openedBrowsers: string[];
}

export interface FakeDesktopShell extends DesktopShell {
  readonly calls: DesktopShellCalls;
}

export function createFakeDesktopShell(overrides: Partial<DesktopShell> = {}): FakeDesktopShell {
  const calls: DesktopShellCalls = { pickFolderInitialDirs: [], openedFolders: [], openedBrowsers: [] };
  return {
    calls,
    async pickFolder(initialDir) {
      calls.pickFolderInitialDirs.push(initialDir);
      return overrides.pickFolder ? overrides.pickFolder(initialDir) : null;
    },
    async openFolder(folderPath) {
      calls.openedFolders.push(folderPath);
      await overrides.openFolder?.(folderPath);
    },
    async openBrowser(url) {
      calls.openedBrowsers.push(url);
      await overrides.openBrowser?.(url);
    },
  };
}
