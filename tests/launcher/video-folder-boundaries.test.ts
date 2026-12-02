import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { arrayOf, isRecord, isString, objectOf, optional } from '../../src/shared/guards.js';
import { parseJson } from '../helpers/narrow.js';

const OXLINT = resolve('node_modules/oxlint/bin/oxlint');
const PLUGIN = resolve('scripts/lint/bireel-plugin.mjs');

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bireel-video-folder-boundaries-'));
  const config = parseJson(await readFile(resolve('.oxlintrc.json'), 'utf8'), isRecord, '.oxlintrc.json');
  config.jsPlugins = [PLUGIN];
  delete config.$schema;
  await writeFile(join(dir, '.oxlintrc.json'), JSON.stringify(config));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeSource(relativePath: string, content: string): Promise<void> {
  const file = join(dir, relativePath);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

function importDiagnostics(): { filename: string; message: string }[] {
  const result = spawnSync(process.execPath, [OXLINT, '-c', '.oxlintrc.json', '-f', 'json', 'src'], {
    cwd: dir,
    encoding: 'utf8',
  });
  const report = parseJson(
    result.stdout,
    objectOf({
      diagnostics: arrayOf(
        objectOf({ filename: isString, code: isString, message: isString, help: optional(isString) }),
      ),
    }),
    'oxlint report',
  );
  return report.diagnostics
    .filter((d) => d.code.includes('no-restricted-imports'))
    .map((d) => ({ filename: d.filename.replaceAll('\\', '/'), message: `${d.message} ${d.help ?? ''}` }))
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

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

describe('subtitles module lint boundaries', () => {
  it('rejects importing a subtitles internal file from outside the module', async () => {
    await writeSource(
      'src/server/stage/translationJobRunner.ts',
      "export { renderBilingualAss } from '../subtitles/pipeline.js';\n",
    );
    await writeSource(
      'src/server/videoFolder/download.ts',
      "export { normalizeSubtitleToSrt } from '../subtitles/pipeline.js';\n",
    );
    await writeSource(
      'src/server/app.ts',
      "export type { TranslationPipelineOptions } from './subtitles/translator.js';\n",
    );

    const diagnostics = importDiagnostics();
    expect(diagnostics.map((d) => d.filename)).toEqual([
      'src/server/app.ts',
      'src/server/stage/translationJobRunner.ts',
      'src/server/videoFolder/download.ts',
    ]);
    for (const d of diagnostics) {
      expect(d.message).toContain('src/server/subtitles/index.ts');
    }
  });

  it('allows the entry from outside and internal files from inside the module', async () => {
    await writeSource(
      'src/server/stage/translationJobRunner.ts',
      "export { renderBilingualAss } from '../subtitles/index.js';\n",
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
