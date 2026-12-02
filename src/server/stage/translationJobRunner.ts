import type { Job, JobTranslationProgress } from '../../shared/types.js';
import {
  SOURCE_SUBTITLE_MISSING_MESSAGE,
  type BeginTranslationFacts,
  type TranslationOutcome,
} from '../../shared/jobLifecycle.js';
import { isTranslationConfigured, type SettingsStore } from '../settingsStore.js';
import type { Clock } from '../clock.js';
import type { StageRun } from './stageRun.js';
import { SourceSubtitleMissingError, type VideoFolders } from '../videoFolder/index.js';
import { buildBilingualSubtitle } from '../subtitles/index.js';
import { createDeepSeekAdapter } from '../deepseek.js';

interface TranslationJobContext {
  settingsStore: SettingsStore;
  clock: Clock;
  videoFolders: VideoFolders;
}

type TranslationStageRun = StageRun<[facts: BeginTranslationFacts], JobTranslationProgress, TranslationOutcome>;

export async function runTranslationJob(
  ctx: TranslationJobContext,
  initialJob: Job,
  run: TranslationStageRun,
): Promise<void> {
  const config = await ctx.settingsStore.getConfig();
  const folder = ctx.videoFolders.at(initialJob.output);
  const translatingJob = await run.begin({
    translationConfigured: isTranslationConfigured(config),
    sourceSubtitleOnDisk: await folder.hasSourceSubtitle(),
  });
  const subtitleTrack = translatingJob?.subtitleTrack;
  if (translatingJob?.status !== 'translating' || !subtitleTrack) {
    return;
  }

  try {
    const bilingual = await buildBilingualSubtitle({
      sourceSubtitle: await folder.readSourceSubtitle(),
      subtitleTrack,
      videoTitle: translatingJob.title,
      deepSeek: createDeepSeekAdapter(config.deepseek, { clock: ctx.clock }),
      clock: ctx.clock,
      signal: run.signal,
      onProgress: (progress) => {
        run.progress({ ...progress });
      },
    });

    if (run.stopped()) {
      return;
    }

    const bilingualSubtitlePath = await folder.writeBilingual(bilingual.assContent);

    await run.settle({
      kind: 'completed',
      bilingualSubtitlePath,
      totalCues: bilingual.totalCues,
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
