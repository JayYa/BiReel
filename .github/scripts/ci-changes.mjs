import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

function writeOutputs(outputs) {
  const outputPath = process.env.GITHUB_OUTPUT;
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
  console.log(lines.join('\n'));
  if (outputPath) {
    appendFileSync(outputPath, `${lines.join('\n')}\n`);
  }
}

function isDocsOnly(file) {
  return (
    file.endsWith('.md') ||
    file.startsWith('docs/') ||
    file.startsWith('.agents/') ||
    file.startsWith('.codex/') ||
    file === 'LICENSE'
  );
}

function isCrossPlatform(file) {
  return (
    file.startsWith('BiReel.') ||
    file.startsWith('scripts/') ||
    file === 'package.json' ||
    file === 'pnpm-lock.yaml' ||
    file === 'pnpm-workspace.yaml' ||
    file === '.node-version' ||
    file.startsWith('.github/') ||
    file.startsWith('src/server/hostPlatform') ||
    file.startsWith('src/server/desktopShell') ||
    file.startsWith('src/server/ytDlp/') ||
    file.startsWith('src/server/ffmpeg/') ||
    file.startsWith('src/server/managedBinaries/') ||
    file.startsWith('src/server/videoFolder/') ||
    file.startsWith('tests/launcher/')
  );
}

function changedFiles() {
  try {
    const out = execFileSync('git', ['diff', '--name-only', 'HEAD^1', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
  writeOutputs({ code: 'true', cross_platform: 'true' });
  process.exit(0);
}

const files = changedFiles();
if (!files || files.length === 0) {
  writeOutputs({ code: 'true', cross_platform: 'true' });
  process.exit(0);
}

const code = !files.every(isDocsOnly);
const crossPlatform = code && files.some(isCrossPlatform);
writeOutputs({ code: String(code), cross_platform: String(crossPlatform) });
