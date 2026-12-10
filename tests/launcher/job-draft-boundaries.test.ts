import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-job-draft-boundaries-');

describe('Job Draft module lint boundaries', () => {
  it('rejects importing a Job Draft internal file from outside the module', async () => {
    await writeSource('src/client/App.tsx', "export { createJobDraft } from './jobDraft/draft.js';\n");
    await writeSource(
      'src/client/components/WorkbenchPage.tsx',
      "export { JobDraftProvider } from '../jobDraft/JobDraftProvider.js';\n",
    );
    await writeSource(
      'src/client/components/workbench/VideoPreviewCard.tsx',
      "export { useJobDraft } from '../../jobDraft/hooks.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/client/App.tsx',
      'src/client/components/workbench/VideoPreviewCard.tsx',
      'src/client/components/WorkbenchPage.tsx',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/client/jobDraft/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource(
      'src/client/components/WorkbenchPage.tsx',
      "export { JobDraftProvider } from '../jobDraft/index.js';\n",
    );
    await writeSource(
      'src/client/components/workbench/VideoPreviewCard.tsx',
      "export { useJobDraft } from '../../jobDraft/index.js';\n",
    );
    await writeSource('src/client/jobDraft/index.ts', "export { createJobDraft } from './draft.js';\n");
    await writeSource('src/client/jobDraft/hooks.ts', "export { JobDraftContext } from './context.js';\n");

    expect(importDiagnostics()).toEqual([]);
  });
});
