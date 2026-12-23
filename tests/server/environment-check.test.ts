import { describe, expect, it } from 'vitest';
import { isTranslationConfigured } from '../../src/server/settings/index.js';
import { cached, environmentCheckWith, stubConfig } from '../helpers/environmentCheck.js';
import { binaryNotFound, ffmpegReporting } from '../helpers/fakeManagedBinaries.js';

describe('Environment Check', () => {
  it('is ready when both tools are usable and current and DeepSeek is configured', async () => {
    const { environmentCheck } = environmentCheckWith();

    const result = await environmentCheck.run(cached);

    expect(result).toMatchObject({
      status: 'ready',
      platform: 'linux',
      ytDlp: {
        available: true,
        version: '2026.08.19',
        outdated: false,
        customPath: '',
      },
      ffmpeg: {
        available: true,
        version: '7.1.1',
        assFilter: true,
        outdated: false,
        customPath: '',
      },
      deepseek: { configured: true, model: 'deepseek-flash' },
    });
  });

  it.each([async () => ' ... subtitles V->V Render subtitles using libass', binaryNotFound])(
    'keeps tools ready without the ass filter',
    async (filters) => {
      const { environmentCheck } = environmentCheckWith({ binaries: { filters } });
      expect(await environmentCheck.run(cached)).toMatchObject({
        status: 'ready',
        ffmpeg: { available: true, assFilter: false },
      });
    },
  );

  describe('status priority', () => {
    it('is translation_unconfigured when the tools are usable but no DeepSeek API Key is saved', async () => {
      const { environmentCheck } = environmentCheckWith({
        config: stubConfig({ apiKey: '' }),
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('translation_unconfigured');
      expect(result.deepseek).toEqual({
        configured: false,
        model: 'deepseek-flash',
      });
    });

    it('ranks tools_outdated above translation_unconfigured', async () => {
      const { environmentCheck } = environmentCheckWith({
        config: stubConfig({ apiKey: '' }),
        binaries: { ffmpeg: ffmpegReporting('4.4.2') },
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('tools_outdated');
      expect(result.deepseek.configured).toBe(false);
    });

    it('stays tools_missing when ffmpeg is outdated but yt-dlp is missing', async () => {
      const { environmentCheck } = environmentCheckWith({
        binaries: { ffmpeg: ffmpegReporting('4.4.2'), ytDlp: binaryNotFound },
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('tools_missing');
      expect(result.ffmpeg.outdated).toBe(true);
    });

    it('is tools_missing when a tool is unavailable even with DeepSeek configured', async () => {
      const { environmentCheck } = environmentCheckWith({
        binaries: { ffmpeg: binaryNotFound },
      });

      const result = await environmentCheck.run(cached);

      expect(result.status).toBe('tools_missing');
      expect(result.deepseek.configured).toBe(true);
      expect(result.ffmpeg.outdated).toBe(false);
    });
  });

  describe('translation configured', () => {
    it('is not configured while the saved DeepSeek API Key is blank', async () => {
      const config = stubConfig({ apiKey: '   ' });
      const { environmentCheck } = environmentCheckWith({ config });

      const result = await environmentCheck.run(cached);

      expect(isTranslationConfigured(config)).toBe(false);
      expect(result.status).toBe('translation_unconfigured');
      expect(result.deepseek.configured).toBe(false);
    });

    it('is configured once an API Key is saved, even with a blank base URL and model', async () => {
      const config = stubConfig({ baseUrl: '', model: ' ' });
      const { environmentCheck } = environmentCheckWith({ config });

      const result = await environmentCheck.run(cached);

      expect(isTranslationConfigured(config)).toBe(true);
      expect(result.deepseek.configured).toBe(true);
    });
  });

  describe('install guidance', () => {
    it.each([
      {
        platform: 'win32',
        ytDlpCommand: 'winget install yt-dlp.yt-dlp',
        ffmpegCommand: 'winget install Gyan.FFmpeg',
        ffmpegHint: '在终端运行 winget install Gyan.FFmpeg 安装',
      },
      {
        platform: 'darwin',
        ytDlpCommand: 'brew install yt-dlp',
        ffmpegCommand: 'brew install ffmpeg',
        ffmpegHint: '在终端运行 brew install ffmpeg 安装',
      },
      {
        platform: 'linux',
        ytDlpCommand: 'pipx install yt-dlp',
        ffmpegCommand: null,
        ffmpegHint: '用发行版包管理器安装（如 sudo apt install ffmpeg）',
      },
    ] as const)(
      'gives $platform install guidance when both tools are missing',
      async ({ platform, ytDlpCommand, ffmpegCommand, ffmpegHint }) => {
        const { environmentCheck } = environmentCheckWith({
          platform,
          binaries: { ytDlp: binaryNotFound, ffmpeg: binaryNotFound },
        });

        const result = await environmentCheck.run(cached);

        expect(result.platform).toBe(platform);
        expect(result.ytDlp.installCommand).toBe(ytDlpCommand);
        expect(result.ytDlp.installHint).toContain(`在终端运行 ${ytDlpCommand} 安装`);
        expect(result.ytDlp.installHint).not.toContain('`');
        expect(result.ffmpeg.installCommand).toBe(ffmpegCommand);
        expect(result.ffmpeg.installHint).toContain(ffmpegHint);
        if (platform !== 'win32') {
          expect(result.ytDlp.installHint).not.toContain('.exe');
          expect(result.ffmpeg.installHint).not.toContain('.exe');
          expect(result.ytDlp.installHint).not.toContain('winget');
        }
      },
    );
  });
});
