import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-app-store-boundaries-');

describe('appStore module lint boundaries', () => {
  it('rejects importing an appStore internal file from outside the module', async () => {
    await writeSource('src/client/App.tsx', "export { createAppStore } from './appStore/store.js';\n");
    await writeSource(
      'src/client/components/Workbench.tsx',
      "export { EXECUTABLE_JOB_COMMANDS } from '../appStore/jobCommands.js';\n",
    );
    await writeSource(
      'src/client/components/settings/SettingsPage.tsx',
      "export { useAppStore } from '../../appStore/hooks.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/client/App.tsx',
      'src/client/components/settings/SettingsPage.tsx',
      'src/client/components/Workbench.tsx',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/client/appStore/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource('src/client/App.tsx', "export { AppStoreProvider } from './appStore/index.js';\n");
    await writeSource('src/client/components/Workbench.tsx', "export { useAppStore } from '../appStore/index.js';\n");
    await writeSource('src/client/appStore/index.ts', "export { createAppStore } from './store.js';\n");
    await writeSource('src/client/appStore/store.ts', "export { reduceJobList } from './jobList.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });
});
