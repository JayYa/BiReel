import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-jobs-boundaries-');

describe('Jobs module lint boundaries', () => {
  it('rejects importing a Jobs internal file from outside the module', async () => {
    await writeSource('src/server/app.ts', "export { JobLedger } from './jobs/jobLedger.js';\n");
    await writeSource(
      'src/server/settings/settingsStore.ts',
      "export { createJobPipeline } from '../jobs/stage/index.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual(['src/server/app.ts', 'src/server/settings/settingsStore.ts']);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/jobs/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource('src/server/app.ts', "export { createJobs } from './jobs/index.js';\n");
    await writeSource('src/server/jobs/index.ts', "export { JobLedger } from './jobLedger.js';\n");
    await writeSource('src/server/jobs/stage/stage.ts', "export type { JobLedger } from '../jobLedger.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });
});

describe('Stage module lint boundaries inside Jobs', () => {
  it('rejects importing a Stage internal file from the rest of the Jobs module', async () => {
    await writeSource('src/server/jobs/jobOrchestrator.ts', "export { createStage } from './stage/stage.js';\n");
    await writeSource('src/server/jobs/index.ts', "export { createJobPipeline } from './stage/jobPipeline.js';\n");

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/server/jobs/index.ts',
      'src/server/jobs/jobOrchestrator.ts',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/jobs/stage/index.ts');
    }
  });

  it('allows the Stage entry from Jobs and internal files from inside Stage', async () => {
    await writeSource('src/server/jobs/jobOrchestrator.ts', "export { createJobPipeline } from './stage/index.js';\n");
    await writeSource('src/server/jobs/stage/downloadStage.ts', "export type { StageDefinition } from './stage.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });
});

describe('Jobs module file system boundary', () => {
  const fsImports = [
    "import fs from 'node:fs';",
    "import fsp from 'node:fs/promises';",
    "import legacy from 'fs';",
    "import legacyPromises from 'fs/promises';",
    'export const all = [fs, fsp, legacy, legacyPromises];',
    '',
  ].join('\n');

  it('rejects node:fs everywhere in Jobs except the Job Ledger', async () => {
    const files = [
      'src/server/jobs/stage/downloadStage.ts',
      'src/server/jobs/stage/translationStage.ts',
      'src/server/jobs/jobOrchestrator.ts',
      'src/server/jobs/jobPreconditions.ts',
    ];
    for (const file of files) {
      await writeSource(file, fsImports);
    }

    const diagnostics = importDiagnostics();
    for (const file of files) {
      const forFile = diagnostics.filter((d) => d.filename === file);
      expect(forFile).toHaveLength(4);
      expect(forFile.filter((d) => d.message.includes('Video Folder'))).toHaveLength(4);
    }
  });

  it('lets the Job Ledger use node:fs to persist the jobs file', async () => {
    await writeSource('src/server/jobs/jobLedger.ts', fsImports);

    expect(importDiagnostics()).toEqual([]);
  });
});
