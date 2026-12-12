import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-desktop-shell-boundaries-');

describe('Desktop Shell module lint boundaries', () => {
  it('rejects importing a Desktop Shell internal file from outside the module', async () => {
    await writeSource(
      'src/server/app.ts',
      "export { createWindowsFolderPicker } from './desktopShell/windowsFolderPicker.js';\n",
    );
    await writeSource(
      'src/server/bootstrap.ts',
      "export { FOLDER_PICKER_LABELS } from './desktopShell/folderPickerLocale.js';\n",
    );
    await writeSource(
      'src/server/jobs/index.ts',
      "export { buildWindowsWorkerScript } from '../desktopShell/windowsFolderPickerScript.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/server/app.ts',
      'src/server/bootstrap.ts',
      'src/server/jobs/index.ts',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/desktopShell/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource(
      'src/server/app.ts',
      "export { createSystemDesktopShell, type DesktopShell } from './desktopShell/index.js';\n",
    );
    await writeSource(
      'src/server/desktopShell/index.ts',
      "export { createWindowsFolderPicker } from './windowsFolderPicker.js';\n",
    );
    await writeSource(
      'src/server/desktopShell/windowsFolderPicker.ts',
      "export { buildWindowsWorkerScript } from './windowsFolderPickerScript.js';\n",
    );

    expect(importDiagnostics()).toEqual([]);
  });
});
