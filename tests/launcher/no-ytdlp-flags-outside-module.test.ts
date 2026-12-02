import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { arrayOf, isRecord, isString, objectOf } from '../../src/shared/guards.js';
import { parseJson } from '../helpers/narrow.js';

const OXLINT = resolve('node_modules/oxlint/bin/oxlint');
const PLUGIN = resolve('scripts/lint/bireel-plugin.mjs');
const RULE = 'no-ytdlp-flags-outside-module';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bireel-ytdlp-flags-'));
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

function flagDiagnostics(): { filename: string; message: string }[] {
  const result = spawnSync(process.execPath, [OXLINT, '-c', '.oxlintrc.json', '-f', 'json', 'src'], {
    cwd: dir,
    encoding: 'utf8',
  });
  const report = parseJson(
    result.stdout,
    objectOf({ diagnostics: arrayOf(objectOf({ filename: isString, code: isString, message: isString })) }),
    'oxlint report',
  );
  return report.diagnostics
    .filter((d) => d.code.includes(RULE))
    .map((d) => ({ filename: d.filename.replaceAll('\\', '/'), message: d.message }));
}

describe('bireel/no-ytdlp-flags-outside-module', () => {
  it('rejects yt-dlp flags in server code outside the yt-dlp module', async () => {
    await writeSource(
      'src/server/a.ts',
      [
        "export const a = ['--cookies', 'file'];",
        "export const b = '--cookies-from-browser';",
        'export const c = `--js-runtimes`;',
        "export const d = ['--ffmpeg-location', '--merge-output-format'];",
        "export const e = '--dump-single-json';",
        '',
      ].join('\n'),
    );

    const diagnostics = flagDiagnostics();
    expect(diagnostics).toHaveLength(6);
    expect(diagnostics.every((d) => d.filename === 'src/server/a.ts')).toBe(true);
    expect(diagnostics[0]?.message).toContain('src/server/ytDlp/');
  });

  it('allows the flags inside the yt-dlp module and unrelated flags elsewhere', async () => {
    await writeSource('src/server/ytDlp/argv.ts', "export const a = ['--cookies', '--js-runtimes'];\n");
    await writeSource(
      'src/server/b.ts',
      "export const a = ['--file-selection', '--version', '--no-open', 'see --cookies docs'];\n",
    );

    expect(flagDiagnostics()).toEqual([]);
  });
});
