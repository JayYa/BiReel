import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-subtitles-boundaries-');

describe('subtitles module lint boundaries', () => {
  it('rejects importing a subtitles internal file from outside the module', async () => {
    await writeSource(
      'src/server/jobs/stage/translationStage.ts',
      "export { renderBilingualAss } from '../../subtitles/pipeline.js';\n",
    );
    await writeSource(
      'src/server/videoFolder/download.ts',
      "export { normalizeSubtitleToSrt } from '../subtitles/pipeline.js';\n",
    );
    await writeSource(
      'src/server/app.ts',
      "export type { TranslateSubtitleCuesParams } from './subtitles/translator.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/server/app.ts',
      'src/server/jobs/stage/translationStage.ts',
      'src/server/videoFolder/download.ts',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/subtitles/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource(
      'src/server/jobs/stage/translationStage.ts',
      "export { buildBilingualSubtitle } from '../../subtitles/index.js';\n",
    );
    await writeSource('src/server/subtitles/translator.ts', "export type { SubtitleCue } from './pipeline.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });

  it('rejects fs inside the subtitles module', async () => {
    await writeSource(
      'src/server/subtitles/pipeline.ts',
      [
        "import fs from 'node:fs';",
        "import fsp from 'node:fs/promises';",
        "import legacy from 'fs';",
        "import legacyPromises from 'fs/promises';",
        'export const all = [fs, fsp, legacy, legacyPromises];',
        '',
      ].join('\n'),
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual(Array(4).fill('src/server/subtitles/pipeline.ts'));
    for (const d of diagnostics) {
      expect(d.message).toContain('subtitles');
    }
  });
});
