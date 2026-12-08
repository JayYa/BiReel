import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { arrayOf, isRecord, isString, objectOf, optional } from '../../src/shared/guards.js';
import { parseJson } from './narrow.js';

const OXLINT = resolve('node_modules/oxlint/bin/oxlint');
const PLUGIN = resolve('scripts/lint/bireel-plugin.mjs');

export interface ImportDiagnostic {
  filename: string;
  message: string;
}

export interface ImportBoundaryLint {
  writeSource: (relativePath: string, content: string) => Promise<void>;
  importDiagnostics: () => ImportDiagnostic[];
}

export function useImportBoundaryLint(tempPrefix: string): ImportBoundaryLint {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), tempPrefix));
    const config = parseJson(await readFile(resolve('.oxlintrc.json'), 'utf8'), isRecord, '.oxlintrc.json');
    config.jsPlugins = [PLUGIN];
    delete config.$schema;
    await writeFile(join(dir, '.oxlintrc.json'), JSON.stringify(config));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  return {
    async writeSource(relativePath, content) {
      const file = join(dir, relativePath);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    },

    importDiagnostics() {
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
        .filter((d) => d.code.includes('no-restricted-imports') || d.code.includes('module-entry-only'))
        .map((d) => ({ filename: d.filename.replaceAll('\\', '/'), message: `${d.message} ${d.help ?? ''}` }))
        .sort((a, b) => a.filename.localeCompare(b.filename));
    },
  };
}
