import {
  beginExportTransition,
  exportOutcomeTransition,
  exportProgressTransition,
  type ExportOutcome,
} from '../../shared/exportLifecycle.js';
import type { Job } from '../../shared/types.js';
import { renderChineseAss } from '../subtitles/index.js';
import { exportVideo } from '../ffmpegExport.js';
import type { CreateJobsOptions } from './index.js';
import type { StageDefinition } from './stage.js';
export function exportStageDefinition(
  options: Pick<CreateJobsOptions, 'hostPlatform' | 'settingsStore' | 'videoFolders' | 'loadSubtitleFonts'>,
): StageDefinition<void, NonNullable<Job['exportProgress']>, ExportOutcome> {
  const { settingsStore, videoFolders, loadSubtitleFonts } = options;
  return {
    name: '导出',
    concurrency: 1,
    runningStatus: 'exporting',
    begin: async () => beginExportTransition,
    transitions: { progress: exportProgressTransition, settle: exportOutcomeTransition },
    work: async (job, handle) => {
      const folder = videoFolders.at(job.output);
      return {
        exportVideoPath: await folder.publishExport(
          job.videoId,
          job.output.videoFilePath,
          handle.signal,
          async (temp) => {
            const burn = async (assPath: string | null) =>
              exportVideo({
                temp,
                host: options.hostPlatform,
                customPath: (await settingsStore.getConfig()).binaries.ffmpegPath,
                job,
                signal: handle.signal,
                report: (progress) => handle.progress(progress),
                assPath,
              });
            const { chineseSubtitlePath, bilingualSubtitlePath } = job.output;
            if (!job.subtitleTrack?.isChinese) return burn(job.subtitleTrack ? bilingualSubtitlePath : null);
            if (!chineseSubtitlePath) throw Error('未找到中文字幕。');

            const srt = await folder.readChineseSubtitle(chineseSubtitlePath, handle.signal);
            const content = await renderChineseAss(srt, {
              fonts: await loadSubtitleFonts(),
              title: job.title,
              orientation: job.orientation,
            });
            handle.signal.throwIfAborted();
            return folder.withTemporaryAss(content, handle.signal, burn);
          },
        ),
      };
    },
    failureOutcome: (err) => ({ errorMessage: '导出失败：' + (err instanceof Error ? err.message : String(err)) }),
    onCancelled: async () => {},
  };
}
