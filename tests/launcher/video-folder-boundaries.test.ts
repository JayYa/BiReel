import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-video-folder-boundaries-');

describe('Video Folder module lint boundaries', () => {
  it('rejects importing a Video Folder internal file from outside the module', async () => {
    await writeSource('src/server/a.ts', "export { cleanTitle } from './videoFolder/naming.js';\n");

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual(['src/server/a.ts']);
    expect(diagnostics[0]?.message).toContain('src/server/videoFolder/index.ts');
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource('src/server/a.ts', "export { createVideoFolders } from './videoFolder/index.js';\n");
    await writeSource('src/server/videoFolder/download.ts', "export { cleanTitle } from './naming.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });

  it('rejects node:fs in the Stage runners and the orchestrator', async () => {
    const fsImports = [
      "import fs from 'node:fs';",
      "import fsp from 'node:fs/promises';",
      "import legacy from 'fs';",
      "import legacyPromises from 'fs/promises';",
      'export const all = [fs, fsp, legacy, legacyPromises];',
      '',
    ].join('\n');
    const files = {
      'src/server/stage/downloadJobRunner.ts': '../videoFolder/naming.js',
      'src/server/stage/translationJobRunner.ts': '../videoFolder/naming.js',
      'src/server/jobOrchestrator.ts': './videoFolder/naming.js',
    };
    for (const [file, internal] of Object.entries(files)) {
      await writeSource(file, `${fsImports}export { cleanTitle } from '${internal}';\n`);
    }

    const diagnostics = importDiagnostics();
    for (const file of Object.keys(files)) {
      const forFile = diagnostics.filter((d) => d.filename === file);
      expect(forFile).toHaveLength(5);
      expect(forFile.filter((d) => d.message.includes('Video Folder'))).toHaveLength(5);
    }
  });

  it('still lets other server files use node:fs', async () => {
    await writeSource('src/server/settingsStore.ts', "import fs from 'node:fs/promises';\nexport const a = fs;\n");

    expect(importDiagnostics()).toEqual([]);
  });
});

describe('Stage module lint boundaries', () => {
  it('rejects importing a Stage internal file from outside the module', async () => {
    await writeSource('src/server/jobOrchestrator.ts', "export { SerialJobQueue } from './stage/serialJobQueue.js';\n");
    await writeSource('src/server/app.ts', "export { createStageRun } from './stage/stageRun.js';\n");

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual(['src/server/app.ts', 'src/server/jobOrchestrator.ts']);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/stage/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource('src/server/jobOrchestrator.ts', "export { SerialJobQueue } from './stage/index.js';\n");
    await writeSource('src/server/stage/downloadJobRunner.ts', "export type { StageRun } from './stageRun.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });
});
