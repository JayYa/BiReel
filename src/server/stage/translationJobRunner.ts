import type { AppConfig, Job, JobTranslationProgress } from '../../shared/types.js';
import {
  SOURCE_SUBTITLE_MISSING_MESSAGE,
  type BeginTranslationFacts,
  type TranslationOutcome,
} from '../../shared/jobLifecycle.js';
import { isTranslationConfigured, type SettingsStore } from '../settingsStore.js';
import type { Clock } from '../clock.js';
import type { StageRun } from './stageRun.js';
import { SourceSubtitleMissingError, type VideoFolder, type VideoFolders } from '../videoFolder/index.js';
import { parseSubtitleCues, preprocessSubtitleCues, renderBilingualAss } from '../subtitlePipeline.js';
import { createDeepSeekAdapter } from '../deepseek.js';
import { translateSubtitleCues, type TranslationPipelineOptions } from '../subtitleTranslator.js';

interface TranslationJobContext {
  settingsStore: SettingsStore;
  clock: Clock;
  videoFolders: VideoFolders;
  translationOptions: TranslationPipelineOptions;
}

type TranslationStageRun = StageRun<[facts: BeginTranslationFacts], JobTranslationProgress, TranslationOutcome>;

type TranslationSetup =
  | { facts: Extract<BeginTranslationFacts, { ok: true }>; config: AppConfig; folder: VideoFolder }
  | { facts: Extract<BeginTranslationFacts, { ok: false }> };

async function prepareTranslation(ctx: TranslationJobContext, job: Job): Promise<TranslationSetup> {
  try {
    const config = await ctx.settingsStore.getConfig();
    const folder = ctx.videoFolders.at(job.output);
    return {
      facts: {
        ok: true,
        translationConfigured: isTranslationConfigured(config),
        sourceSubtitleOnDisk: await folder.hasSourceSubtitle(),
      },
      config,
      folder,
    };
  } catch (err) {
    return { facts: { ok: false, message: `翻译失败：${err instanceof Error ? err.message : String(err)}` } };
  }
}

export async function runTranslationJob(
  ctx: TranslationJobContext,
  initialJob: Job,
  run: TranslationStageRun,
): Promise<void> {
  const setup = await prepareTranslation(ctx, initialJob);
  const translatingJob = await run.begin(setup.facts);
  const subtitleTrack = translatingJob?.subtitleTrack;
  if (translatingJob?.status !== 'translating' || !subtitleTrack || !('folder' in setup)) {
    return;
  }
  const { config, folder } = setup;

  try {
    const sourceSubtitleContent = await folder.readSourceSubtitle();

    const parsedCues = parseSubtitleCues(sourceSubtitleContent);
    const preparedCues = preprocessSubtitleCues(parsedCues, subtitleTrack.origin);
    if (preparedCues.length === 0) {
      throw new Error('预处理后的字幕内容为空，无法翻译。');
    }

    run.progress({ completedCues: 0, totalCues: preparedCues.length });

    const bilingualCues = await translateSubtitleCues({
      clock: ctx.clock,
      cues: preparedCues,
      sourceLanguage: `${subtitleTrack.languageName} (${subtitleTrack.languageCode})`,
      videoTitle: translatingJob.title,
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

    const assContent = renderBilingualAss(bilingualCues, { title: translatingJob.title });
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
    await run.settle({ kind: 'failed', errorMessage: translationFailureMessage(err) });
  }
}

function translationFailureMessage(err: unknown): string {
  if (err instanceof SourceSubtitleMissingError) {
    return SOURCE_SUBTITLE_MISSING_MESSAGE;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  return '字幕翻译失败，请检查 DeepSeek 配置或网络连接后重试翻译。';
}
