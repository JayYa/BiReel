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

  it('still lets other server files use node:fs', async () => {
    await writeSource(
      'src/server/settings/settingsStore.ts',
      "import fs from 'node:fs/promises';\nexport const a = fs;\n",
    );

    expect(importDiagnostics()).toEqual([]);
  });
});
