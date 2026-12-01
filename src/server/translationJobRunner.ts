import fs from 'node:fs/promises';
import path from 'node:path';
import type { Job, JobTranslationProgress } from '../shared/types.js';
import {
  missingTranslationKeyOutcome,
  type TranslationOutcome,
} from '../shared/jobLifecycle.js';
import { isTranslationConfigured, type SettingsStore } from './settingsStore.js';
import type { Clock } from './clock.js';
import type { StageRun } from './stageRun.js';
import {
  parseSubtitleCues,
  preprocessSubtitleCues,
  renderBilingualAss,
} from './subtitlePipeline.js';
import {
  translateSubtitleCues,
  type TranslationPipelineOptions,
} from './subtitleTranslator.js';

export interface TranslationJobContext {
  settingsStore: SettingsStore;
  clock: Clock;
  translationOptions: TranslationPipelineOptions;
}

export type TranslationStageRun = StageRun<[totalCues: number], JobTranslationProgress, TranslationOutcome>;

export async function runTranslationJob(
  ctx: TranslationJobContext,
  initialJob: Job,
  signal: AbortSignal,
  run: TranslationStageRun,
): Promise<void> {
  const subtitleTrack = initialJob.subtitleTrack;
  const sourceSubtitlePath = initialJob.output.sourceSubtitlePath;

  if (!subtitleTrack || subtitleTrack.isChinese) {
    return;
  }

  if (!sourceSubtitlePath) {
    await run.settle({
      kind: 'failed',
      errorMessage: '未找到原始 Source Subtitle 文件，请重新下载后再试。',
    });
    return;
  }

  try {
    const sourceSubtitleContent = await fs.readFile(sourceSubtitlePath, 'utf8');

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
      config: config.deepseek,
      signal,
      ...ctx.translationOptions,
      onProgress: (progress) => {
        run.progress({ ...progress });
      },
    });

    if (run.stopped()) {
      return;
    }

    const assContent = renderBilingualAss(bilingualCues, { title: initialJob.title });
    const bilingualSubtitlePath = path.join(
      initialJob.output.videoFolder,
      `${initialJob.output.baseFileName}.ass`,
    );
    await fs.mkdir(initialJob.output.videoFolder, { recursive: true });
    await fs.writeFile(bilingualSubtitlePath, assContent, 'utf8');
    await fs
      .rm(path.join(initialJob.output.videoFolder, `${initialJob.output.baseFileName}.srt`), {
        force: true,
      })
      .catch(() => {});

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
