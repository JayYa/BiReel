import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-settings-boundaries-');

describe('Settings module lint boundaries', () => {
  it('rejects importing a Settings internal file from outside the module', async () => {
    await writeSource('src/server/app.ts', "export { SettingsStore } from './settings/settingsStore.js';\n");
    await writeSource(
      'src/server/jobs/stage/downloadStage.ts',
      "export type { SyncedCookiesStore } from '../../settings/syncedCookies.js';\n",
    );
    await writeSource(
      'src/server/subtitles/pipeline.ts',
      "export { isTranslationConfigured } from '../settings/deepSeekDraft.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/server/app.ts',
      'src/server/jobs/stage/downloadStage.ts',
      'src/server/subtitles/pipeline.ts',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/settings/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource('src/server/app.ts', "export { SettingsStore } from './settings/index.js';\n");
    await writeSource(
      'src/server/jobs/stage/jobPipeline.ts',
      "export type { SettingsStore } from '../../settings/index.js';\n",
    );
    await writeSource('src/server/settings/index.ts', "export { SettingsStore } from './settingsStore.js';\n");
    await writeSource(
      'src/server/settings/settingsStore.ts',
      "export { SyncedCookiesStore } from './syncedCookies.js';\n",
    );

    expect(importDiagnostics()).toEqual([]);
  });
});
