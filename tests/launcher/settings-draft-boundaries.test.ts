import { describe, expect, it } from 'vitest';
import { useImportBoundaryLint } from '../helpers/importBoundaryLint.js';

const { writeSource, importDiagnostics } = useImportBoundaryLint('bireel-settings-draft-boundaries-');

describe('Settings Draft module lint boundaries', () => {
  it('rejects importing a Settings Draft internal file from outside the module', async () => {
    await writeSource('src/client/App.tsx', "export { createSettingsDraft } from './settingsDraft/draft.js';\n");
    await writeSource(
      'src/client/components/SettingsPage.tsx',
      "export { SettingsDraftProvider } from '../settingsDraft/SettingsDraftProvider.js';\n",
    );
    await writeSource(
      'src/client/components/settings/DeepSeekSection.tsx',
      "export { useSettingsDraft } from '../../settingsDraft/hooks.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/client/App.tsx',
      'src/client/components/settings/DeepSeekSection.tsx',
      'src/client/components/SettingsPage.tsx',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/client/settingsDraft/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource(
      'src/client/components/SettingsPage.tsx',
      "export { SettingsDraftProvider } from '../settingsDraft/index.js';\n",
    );
    await writeSource(
      'src/client/components/settings/DeepSeekSection.tsx',
      "export { useSettingsDraft } from '../../settingsDraft/index.js';\n",
    );
    await writeSource('src/client/settingsDraft/index.ts', "export { createSettingsDraft } from './draft.js';\n");
    await writeSource(
      'src/client/settingsDraft/SettingsDraftProvider.tsx',
      "import { SettingsDraftContext } from './hooks.js';\n",
    );

    expect(importDiagnostics()).toEqual([]);
  });
});
