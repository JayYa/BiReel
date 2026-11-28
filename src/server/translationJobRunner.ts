import fs from 'node:fs/promises';
import path from 'node:path';
import type { Job } from '../shared/types.js';
import type { JobRunContext } from './jobRunContext.js';
import { isoNow } from './clock.js';
import {
  parseSubtitleCues,
  preprocessSubtitleCues,
  renderBilingualAss,
} from './subtitlePipeline.js';
import {
  translateSubtitleCues,
  type TranslationPipelineOptions,
} from './subtitleTranslator.js';

export interface TranslationJobContext extends JobRunContext {
  translationOptions: TranslationPipelineOptions;
}

export async function runTranslationJob(
  ctx: TranslationJobContext,
  initialJob: Job,
  signal: AbortSignal,
): Promise<void> {
  const stopped = () => ctx.isShuttingDown() || signal.aborted;
  const subtitleTrack = initialJob.subtitleTrack;
  const sourceSubtitlePath = initialJob.output.sourceSubtitlePath;

  if (!subtitleTrack || subtitleTrack.isChinese) {
    return;
  }

  if (!sourceSubtitlePath) {
    await ctx.updateJobIf(
      initialJob.id,
      (current) =>
        current.status === 'queued_translation' || current.status === 'translating',
      (current) => ({
        ...current,
        status: 'translation_failed',
        errorMessage: '未找到原始 Source Subtitle 文件，请重新下载后再试。',
      }),
    );
    return;
  }

  try {
    const sourceSubtitleContent = await fs.readFile(sourceSubtitlePath, 'utf8');
    if (stopped()) {
      return;
    }

    const parsedCues = parseSubtitleCues(sourceSubtitleContent);
    const preparedCues = preprocessSubtitleCues(parsedCues, subtitleTrack.origin);
    if (preparedCues.length === 0) {
      throw new Error('预处理后的字幕内容为空，无法翻译。');
    }

    const { job: translatingJob, updated: enteredTranslating } = await ctx.updateJobIf(
      initialJob.id,
      (current) => current.status === 'queued_translation',
      (current) => ({
        ...current,
        status: 'translating',
        errorMessage: null,
        translationProgress: {
          completedCues: 0,
          totalCues: preparedCues.length,
        },
      }),
    );
    if (!translatingJob || !enteredTranslating || stopped()) {
      return;
    }

    const config = await ctx.settingsStore.getConfig();
    if (!config.deepseek.apiKey.trim()) {
      throw new Error(
        '尚未配置 DeepSeek API Key，请前往「设置」页填写并保存后点击「仅重试翻译」。',
      );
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
        if (stopped()) {
          return;
        }
        const snapshot = { ...progress };
        void ctx.updateJobIf(
          initialJob.id,
          (current) => current.status === 'translating',
          (current) => ({ ...current, translationProgress: snapshot }),
        );
      },
    });

    if (stopped()) {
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

    if (stopped()) {
      return;
    }

    const completedAt = isoNow(ctx.clock);
    await ctx.updateJobIf(
      initialJob.id,
      (current) => current.status === 'translating',
      (current) => ({
        ...current,
        status: 'completed',
        translationProgress: {
          completedCues: preparedCues.length,
          totalCues: preparedCues.length,
        },
        output: {
          ...current.output,
          chineseSubtitlePath: null,
          bilingualSubtitlePath,
        },
        errorMessage: null,
        completedAt,
      }),
    );
  } catch (err) {
    if (stopped() || (err instanceof Error && err.name === 'AbortError')) {
      return;
    }
    const message =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : '字幕翻译失败，请检查 DeepSeek 配置或网络连接后重试翻译。';
    await ctx.updateJobIf(
      initialJob.id,
      (current) =>
        current.status === 'queued_translation' || current.status === 'translating',
      (current) => ({
        ...current,
        status: 'translation_failed',
        errorMessage: message,
      }),
    );
  }
}
