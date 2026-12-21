import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-environment-check-boundaries-');

describe('Environment Check module lint boundaries', () => {
  it('rejects importing an Environment Check internal file from outside the module', async () => {
    await writeSource('src/server/app.ts', "export { probeFfmpeg } from './environmentCheck/binaryLookup.js';\n");
    await writeSource(
      'src/server/jobs/stage/downloadStage.ts',
      "export { probeYtDlp } from '../../environmentCheck/binaryLookup.js';\n",
    );
    await writeSource(
      'src/server/subtitles/pipeline.ts',
      "export { resolveFfmpegLocation } from '../environmentCheck/binaryLookup.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/server/app.ts',
      'src/server/jobs/stage/downloadStage.ts',
      'src/server/subtitles/pipeline.ts',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/environmentCheck/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource(
      'src/server/subtitles/pipeline.ts',
      "export { createEnvironmentCheck } from '../environmentCheck/index.js';\n",
    );
    await writeSource(
      'src/server/environmentCheck/index.ts',
      "export { resolveFfmpegLocation } from './binaryLookup.js';\n",
    );

    expect(importDiagnostics()).toEqual([]);
  });
});
