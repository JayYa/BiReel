import { ToolUpdateInProgressError } from '../../src/server/tools/index.js';
import { expect, it } from 'vitest';
import { environmentCheckWith, stubConfig } from '../helpers/environmentCheck.js';

it('blocks Tool Updates from the first pending submission through the last active Stage', async () => {
  let active = false;
  const { tools } = environmentCheckWith({ hasActiveToolStage: async () => active });
  const pending = Promise.withResolvers<void>();
  const last = tools.withToolStageAccess(() => pending.promise);
  await tools.withToolStageAccess(async () => {});
  await expect(tools.updates.start('ffmpeg')).rejects.toMatchObject({ code: 'TOOL_UPDATE_BUSY' });
  active = true;
  pending.resolve();
  await last;
  await expect(tools.updates.start('ffmpeg')).rejects.toMatchObject({ code: 'TOOL_UPDATE_BUSY' });
  active = false;
  await expect(tools.updates.start('ffmpeg')).rejects.toMatchObject({ code: 'TOOL_UPDATE_NOT_SUPPORTED' });
});
it('reserves access before reading the Job Ledger and releases it after a failed read', async () => {
  const pending = Promise.withResolvers<boolean>();
  const { tools } = environmentCheckWith({ hasActiveToolStage: () => pending.promise });
  const update = tools.updates.start('ffmpeg');
  await expect(tools.withToolStageAccess(async () => true)).rejects.toBeInstanceOf(ToolUpdateInProgressError);
  await expect(tools.updates.start('yt-dlp')).rejects.toMatchObject({ code: 'TOOL_UPDATE_BUSY' });
  pending.reject(new Error('ledger'));
  await expect(update).rejects.toThrow('ledger');
  await expect(tools.withToolStageAccess(async () => true)).resolves.toBe(true);
});

it('uses a draft yt-dlp path only for that check and falls back to Saved Settings for an empty draft', async () => {
  const { tools } = environmentCheckWith({ config: stubConfig({ ytDlpPath: '/saved/yt-dlp' }) });
  expect(await tools.resolveYtDlp('/draft/yt-dlp')).toBe('/draft/yt-dlp');
  expect(await tools.resolveYtDlp('')).toBe('/saved/yt-dlp');
  expect(await tools.resolveYtDlp()).toBe('/saved/yt-dlp');
});

it('probes the configured ffmpeg for ASS support only when the export needs subtitles', async () => {
  const checked: string[] = [];
  const { tools } = environmentCheckWith({
    config: stubConfig({ ffmpegPath: '/custom/ffmpeg' }),
    binaries: {
      filters: async (binary) => {
        checked.push(binary);
        return ' .. ass V->V Render ASS subtitles';
      },
    },
  });
  expect(await tools.checkExportFfmpeg(false)).toEqual({ ffmpegAvailable: true, assFilter: false });
  expect(checked).toEqual([]);
  expect(await tools.checkExportFfmpeg(true)).toEqual({ ffmpegAvailable: true, assFilter: true });
  expect(checked).toEqual(['/custom/ffmpeg']);
});
