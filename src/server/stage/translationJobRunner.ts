import type { Job, JobTranslationProgress } from '../../shared/types.js';
import {
  missingTranslationKeyOutcome,
  TRANSLATION_NOT_APPLICABLE_MESSAGE,
  type TranslationOutcome,
} from '../../shared/jobLifecycle.js';
import { isTranslationConfigured, type SettingsStore } from '../settingsStore.js';
import type { Clock } from '../clock.js';
import type { StageRun } from './stageRun.js';
import { MISSING_SOURCE_SUBTITLE, type VideoFolders } from '../videoFolder/index.js';
import { parseSubtitleCues, preprocessSubtitleCues, renderBilingualAss } from '../subtitlePipeline.js';
import { createDeepSeekAdapter } from '../deepseek.js';
import { translateSubtitleCues, type TranslationPipelineOptions } from '../subtitleTranslator.js';

export interface TranslationJobContext {
  settingsStore: SettingsStore;
  clock: Clock;
  videoFolders: VideoFolders;
  translationOptions: TranslationPipelineOptions;
}

export type TranslationStageRun = StageRun<[totalCues: number], JobTranslationProgress, TranslationOutcome>;

export async function runTranslationJob(
  ctx: TranslationJobContext,
  initialJob: Job,
  run: TranslationStageRun,
): Promise<void> {
  const subtitleTrack = initialJob.subtitleTrack;
  const sourceSubtitlePath = initialJob.output.sourceSubtitlePath;

  if (!subtitleTrack || subtitleTrack.isChinese) {
    await run.settle({
      kind: 'failed',
      errorMessage: TRANSLATION_NOT_APPLICABLE_MESSAGE,
    });
    return;
  }

  if (!sourceSubtitlePath) {
    await run.settle({
      kind: 'failed',
      errorMessage: MISSING_SOURCE_SUBTITLE,
    });
    return;
  }

  try {
    const folder = ctx.videoFolders.at(initialJob.output);
    const sourceSubtitleContent = await folder.readSourceSubtitle();

    const parsedCues = parseSubtitleCues(sourceSubtitleContent);
    const preparedCues = preprocessSubtitleCues(parsedCues, subtitleTrack.origin);
    if (preparedCues.length === 0) {
      throw new Error('预处理后的字幕内容为空，无法翻译。');
    }

    const config = await ctx.settingsStore.getConfig();
    if (!isTranslationConfigured(config)) {
      await run.settle(missingTranslationKeyOutcome());
      return;
    }

    const translatingJob = await run.begin(preparedCues.length);
    if (!translatingJob) {
      return;
    }

    const bilingualCues = await translateSubtitleCues({
      clock: ctx.clock,
      cues: preparedCues,
      sourceLanguage: `${subtitleTrack.languageName} (${subtitleTrack.languageCode})`,
      videoTitle: initialJob.title,
      deepSeek: createDeepSeekAdapter(config.deepseek, { clock: ctx.clock }),
      signal: run.signal,
      ...ctx.translationOptions,
      onProgress: (progress) => {
        run.progress({ ...progress });
      },
    });

    if (run.stopped()) {
      return;
    }

    const assContent = renderBilingualAss(bilingualCues, { title: initialJob.title });
    const bilingualSubtitlePath = await folder.writeBilingual(assContent);

    await run.settle({
      kind: 'completed',
      bilingualSubtitlePath,
      totalCues: preparedCues.length,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return;
    }
    const message =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : '字幕翻译失败，请检查 DeepSeek 配置或网络连接后重试翻译。';
    await run.settle({ kind: 'failed', errorMessage: message });
  }
}
