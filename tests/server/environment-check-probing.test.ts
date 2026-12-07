import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSystemHostAdapter } from '../../src/server/hostAdapter.js';
import { cached, environmentCheckWith, stubConfig } from '../helpers/environmentCheck.js';
import { createFakeCommandRunner, createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { failFsCallFor } from '../helpers/fsFailure.js';

describe('Environment Check probing the tools', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('probes the saved custom binary paths and reports them', async () => {
    const { environmentCheck, calls } = environmentCheckWith({
      config: stubConfig({ ytDlpPath: 'C:\\Tools\\yt-dlp.exe', ffmpegPath: 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe' }),
    });

    const result = await environmentCheck.run(cached);

    expect(calls.checkYtDlpPaths).toEqual(['C:\\Tools\\yt-dlp.exe']);
    expect(calls.checkFfmpegPaths).toEqual(['C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe']);
    expect(result.ytDlp.customPath).toBe('C:\\Tools\\yt-dlp.exe');
    expect(result.ffmpeg.customPath).toBe('C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe');
  });

  it('reports a rejecting probe as unavailable with its error and keeps the other result', async () => {
    const { environmentCheck } = environmentCheckWith({
      hostOverrides: {
        async checkFfmpeg() {
          throw new Error('EACCES: lookup failed');
        },
      },
    });

    const result = await environmentCheck.run(cached);

    expect(result.status).toBe('missing_dependencies');
    expect(result.ytDlp).toMatchObject({ available: true, version: '2026.08.19' });
    expect(result.ffmpeg).toMatchObject({
      available: false,
      version: null,
      resolvedPath: 'ffmpeg',
      error: 'EACCES: lookup failed',
    });
    expect(result.ffmpeg.installHint).toContain('ffmpeg');
  });

  it('falls back to the custom path when a probe of a custom path rejects', async () => {
    const { environmentCheck } = environmentCheckWith({
      config: stubConfig({ ytDlpPath: '/opt/tools/yt-dlp' }),
      hostOverrides: {
        async checkYtDlp() {
          throw new Error('EPERM');
        },
      },
    });

    const result = await environmentCheck.run(cached);

    expect(result.ytDlp).toMatchObject({ available: false, resolvedPath: '/opt/tools/yt-dlp', error: 'EPERM' });
  });

  it('reports both tools unavailable when the real lookup throws', async () => {
    const adapterHost = createFakeHostPlatform('linux');
    Object.defineProperty(adapterHost, 'homedir', {
      get() {
        throw new Error('homedir unavailable');
      },
    });
    const { environmentCheck } = environmentCheckWith({
      baseHostAdapter: createSystemHostAdapter({ hostPlatform: adapterHost }),
    });

    const result = await environmentCheck.run(cached);

    expect(result.status).toBe('missing_dependencies');
    for (const [entry, binary] of [
      [result.ytDlp, 'yt-dlp'],
      [result.ffmpeg, 'ffmpeg'],
    ] as const) {
      expect(entry).toMatchObject({
        available: false,
        version: null,
        resolvedPath: binary,
        error: 'homedir unavailable',
      });
    }
  });

  describe('through the real WinGet lookup', () => {
    const tempRoots: string[] = [];

    afterEach(async () => {
      for (let tempRoot = tempRoots.pop(); tempRoot !== undefined; tempRoot = tempRoots.pop()) {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    async function placeStub(filePath: string): Promise<void> {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, 'stub', 'utf8');
    }

    async function wingetRoot(): Promise<string> {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-environment-check-'));
      tempRoots.push(root);
      return root;
    }

    it('finds WinGet-installed yt-dlp and ffmpeg', async () => {
      const root = await wingetRoot();
      const ytDlp = path.join(root, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
      const ffmpeg = path.join(
        root,
        'Microsoft',
        'WinGet',
        'Packages',
        'Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe',
        'ffmpeg-9.1-full_build',
        'bin',
        'ffmpeg.exe',
      );
      await placeStub(ytDlp);
      await placeStub(ffmpeg);
      const commands = createFakeCommandRunner({
        async execFile(command, args) {
          if (command === ytDlp) return { stdout: '2026.08.19\r\n', stderr: '' };
          if (command === ffmpeg && args[0] === '-version') {
            return {
              stdout: 'ffmpeg version 9.1-full_build Copyright (c) 2000-2026 the FFmpeg developers\r\n',
              stderr: '',
            };
          }
          throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
        },
      });
      const hostPlatform = createFakeHostPlatform('win32', { env: { LOCALAPPDATA: root }, commands });
      const { environmentCheck } = environmentCheckWith({
        platform: 'win32',
        baseHostAdapter: createSystemHostAdapter({ hostPlatform }),
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('ready');
      expect(result.ytDlp).toMatchObject({ available: true, version: '2026.08.19', resolvedPath: ytDlp });
      expect(result.ffmpeg).toMatchObject({ available: true, version: '9.1-full_build', resolvedPath: ffmpeg });
    });

    it('reports ffmpeg missing when the WinGet Packages root cannot be read', async () => {
      const root = await wingetRoot();
      const ytDlp = path.join(root, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
      const packagesRoot = path.join(root, 'Microsoft', 'WinGet', 'Packages');
      await placeStub(ytDlp);
      await fs.mkdir(packagesRoot, { recursive: true });
      failFsCallFor('readdir', packagesRoot, 'EACCES');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const commands = createFakeCommandRunner({
        async execFile(command) {
          if (command === ytDlp) return { stdout: '2026.08.19\n', stderr: '' };
          throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' });
        },
      });
      const hostPlatform = createFakeHostPlatform('win32', { env: { LOCALAPPDATA: root }, commands });
      const { environmentCheck } = environmentCheckWith({
        platform: 'win32',
        baseHostAdapter: createSystemHostAdapter({ hostPlatform }),
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('missing_dependencies');
      expect(result.ytDlp).toMatchObject({ available: true, resolvedPath: ytDlp });
      expect(result.ffmpeg).toMatchObject({
        available: false,
        version: null,
        resolvedPath: 'ffmpeg',
        error: '未找到可执行文件（ENOENT）',
      });
      expect(result.ffmpeg.installCommand).toBe('winget install Gyan.FFmpeg');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[BiReel\].*Packages.*EACCES/);
    });
  });
});
