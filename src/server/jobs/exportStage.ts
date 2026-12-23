import {
  beginExportTransition,
  exportOutcomeTransition,
  exportProgressTransition,
  type ExportOutcome,
} from '../../shared/jobLifecycle.js';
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
      const { videoFolder, videoFilePath: sourceVideoPath, chineseSubtitlePath, bilingualSubtitlePath } = job.output;
      if (!sourceVideoPath) throw Error('未找到源视频。');
      const renderAss = async (srt: string) =>
        renderChineseAss(srt, { fonts: await loadSubtitleFonts(), title: job.title, orientation: job.orientation });
      const subtitle = !job.subtitleTrack
        ? null
        : job.subtitleTrack.isChinese
          ? { kind: 'chinese' as const, path: chineseSubtitlePath, renderAss }
          : { kind: 'bilingual' as const, path: bilingualSubtitlePath };
      const { signal } = handle;
      const customPath = (await settingsStore.getConfig()).binaries.ffmpegPath;
      const exportVideoPath = await folder.publishExport(
        { videoId: job.videoId, sourceVideoPath, signal, subtitle },
        ({ tempVideoPath, assPath }) =>
          exportVideo({
            host: options.hostPlatform,
            customPath,
            videoFolder,
            sourceVideoPath,
            assPath,
            outputPath: tempVideoPath,
            durationSeconds: job.durationSeconds,
            signal,
            report: (progress) => handle.progress(progress),
          }),
      );
      return { exportVideoPath };
    },
    failureOutcome: (err) => ({ errorMessage: '导出失败：' + (err instanceof Error ? err.message : String(err)) }),
    onCancelled: async () => {},
  };
}
