import type { DesktopShell } from '../../src/server/desktopShell/index.js';

export interface DesktopShellCalls {
  pickFolderInitialDirs: Array<string | undefined>;
  warmupFolderPickerCount: number;
  openedFolders: string[];
  openedBrowsers: string[];
  disposedCount: number;
}

export interface FakeDesktopShell extends DesktopShell {
  readonly calls: DesktopShellCalls;
}

export function createFakeDesktopShell(overrides: Partial<DesktopShell> = {}): FakeDesktopShell {
  const calls: DesktopShellCalls = {
    pickFolderInitialDirs: [],
    warmupFolderPickerCount: 0,
    openedFolders: [],
    openedBrowsers: [],
    disposedCount: 0,
  };
  return {
    calls,
    async pickFolder(initialDir) {
      calls.pickFolderInitialDirs.push(initialDir);
      return overrides.pickFolder ? overrides.pickFolder(initialDir) : null;
    },
    warmupFolderPicker() {
      calls.warmupFolderPickerCount += 1;
      overrides.warmupFolderPicker?.();
    },
    async openFolder(folderPath) {
      calls.openedFolders.push(folderPath);
      await overrides.openFolder?.(folderPath);
    },
    async openBrowser(url) {
      calls.openedBrowsers.push(url);
      await overrides.openBrowser?.(url);
    },
    async dispose() {
      calls.disposedCount += 1;
      await overrides.dispose?.();
    },
  };
}
