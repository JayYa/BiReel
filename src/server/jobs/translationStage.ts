import type { DeepSeekConfig, JobTranslationProgress } from '../../shared/types.js';
import {
  SOURCE_SUBTITLE_MISSING_MESSAGE,
  translationOutcomeTransition,
  translationProgressTransition,
  type TranslationOutcome,
} from '../../shared/jobLifecycle.js';
import type { Clock } from '../clock.js';
import { buildBilingualSubtitle, type DeepSeekPort, type SubtitleFontFiles } from '../subtitles/index.js';
import { SourceSubtitleMissingError, type VideoFolders } from '../videoFolder/index.js';
import type { ConfigReader, JobPreconditions } from './jobPreconditions.js';
import type { StageDefinition } from './stage.js';

export interface TranslationStageDeps {
  settingsStore: ConfigReader;
  preconditions: JobPreconditions;
  clock: Clock;
  videoFolders: VideoFolders;
  createDeepSeekPort: (config: DeepSeekConfig) => DeepSeekPort;
  loadSubtitleFonts: () => Promise<SubtitleFontFiles>;
}

function translationFailureMessage(err: unknown): string {
  if (err instanceof SourceSubtitleMissingError) {
    return SOURCE_SUBTITLE_MISSING_MESSAGE;
  }
  if (Error.isError(err) && err.message.trim()) {
    return err.message.trim();
  }
  return '字幕翻译失败，请检查 DeepSeek 配置或网络连接后重试翻译。';
}

export function translationStageDefinition(
  deps: TranslationStageDeps,
): StageDefinition<void, JobTranslationProgress, TranslationOutcome> {
  const { settingsStore, preconditions, clock, videoFolders, createDeepSeekPort, loadSubtitleFonts } = deps;

  return {
    concurrency: 1,
    name: '翻译',
    runningStatus: 'translating',
    transitions: {
      progress: translationProgressTransition,
      settle: translationOutcomeTransition,
    },
    begin: (job) => preconditions.beginTranslation(job),
    work: async (job, handle) => {
      const { subtitleTrack } = job;
      if (!subtitleTrack) {
        throw new Error('翻译任务缺少字幕轨道，无法翻译。');
      }
      const folder = videoFolders.at(job.output, job.videoId);
      const config = await settingsStore.getConfig();
      const fonts = await loadSubtitleFonts();
      const bilingual = await buildBilingualSubtitle({
        sourceSubtitle: await folder.readSourceSubtitle(),
        subtitleTrack,
        videoTitle: job.title,
        orientation: job.orientation,
        fonts,
        deepSeek: createDeepSeekPort(config.deepseek),
        clock,
        signal: handle.signal,
        onProgress: (progress) => {
          handle.progress({ ...progress });
        },
      });

      if (handle.stopped()) {
        return 'stopped';
      }

      const bilingualSubtitlePath = await folder.writeBilingual(bilingual.assContent);
      return { kind: 'completed', bilingualSubtitlePath, totalCues: bilingual.totalCues };
    },
    failureOutcome: (err) => ({ kind: 'failed', errorMessage: translationFailureMessage(err) }),
    onCancelled: async () => {},
  };
}
