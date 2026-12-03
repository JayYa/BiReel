import { describe, expect, it } from 'vitest';
import {
  beginTranslationTransition,
  translationOutcomeTransition,
  translationProgressTransition,
} from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';
import { statusesExcept } from '../helpers/jobStatuses.js';

const NOW = '2026-02-02T12:00:00.000Z';
const FOLDER = '/downloads/Translated Video [trVid000001]';

function makeJob(status: JobStatus): Job {
  return {
    id: 'job-1',
    videoId: 'trVid000001',
    canonicalUrl: 'https://www.youtube.com/watch?v=trVid000001',
    title: 'Translated Video',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 180,
    durationText: '03:00',
    qualityHeight: 1080,
    qualityLabel: '1080p',
    subtitleTrack: {
      id: 'en',
      languageCode: 'en',
      languageName: 'English',
      origin: 'manual',
      isChinese: false,
    },
    status,
    downloadProgress: {
      percent: 100,
      speedText: null,
      totalSizeText: null,
      downloadedText: null,
      etaText: null,
    },
    translationProgress: { completedCues: 3, totalCues: 10 },
    output: {
      videoFolder: FOLDER,
      baseFileName: 'Translated Video [trVid000001]',
      videoFilePath: `${FOLDER}/Translated Video [trVid000001].mp4`,
      chineseSubtitlePath: `${FOLDER}/Translated Video [trVid000001].srt`,
      sourceSubtitlePath: `${FOLDER}/Translated Video [trVid000001].en.vtt`,
      bilingualSubtitlePath: null,
    },
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
  };
}

const completed = {
  kind: 'completed',
  bilingualSubtitlePath: `${FOLDER}/Translated Video [trVid000001].ass`,
  totalCues: 10,
} as const;
const failed = { kind: 'failed', errorMessage: 'DeepSeek 请求失败' } as const;
const NOT_TRANSLATING = {
  ok: false,
  code: 'JOB_NOT_TRANSLATING',
  message: '任务已不在翻译中，翻译结果不再写入。',
};

describe('translation stage outcome', () => {
  it('a completed translation finishes the Job with the Bilingual Subtitle and full progress', () => {
    expect(translationOutcomeTransition(makeJob('translating'), completed, NOW)).toEqual({
      ok: true,
      job: {
        ...makeJob('translating'),
        status: 'completed',
        translationProgress: { completedCues: 10, totalCues: 10 },
        output: {
          ...makeJob('translating').output,
          chineseSubtitlePath: null,
          bilingualSubtitlePath: `${FOLDER}/Translated Video [trVid000001].ass`,
        },
        errorMessage: null,
        completedAt: NOW,
      },
    });
  });

  it.each(statusesExcept('translating'))('a completed translation is refused for a %s Job', (status) => {
    expect(translationOutcomeTransition(makeJob(status), completed, NOW)).toEqual(NOT_TRANSLATING);
  });

  it('a failed translation marks a translating Job translation_failed with the error', () => {
    expect(translationOutcomeTransition(makeJob('translating'), failed, NOW)).toEqual({
      ok: true,
      job: { ...makeJob('translating'), status: 'translation_failed', errorMessage: 'DeepSeek 请求失败' },
    });
  });

  it.each(statusesExcept('translating'))('a failed translation is refused for a %s Job', (status) => {
    expect(translationOutcomeTransition(makeJob(status), failed, NOW)).toEqual(NOT_TRANSLATING);
  });
});

describe('translation stage begin', () => {
  const READY = { translationConfigured: true, sourceSubtitleOnDisk: true };
  const CHINESE = {
    id: 'zh-Hans',
    languageCode: 'zh-Hans',
    languageName: 'Chinese (Simplified)',
    origin: 'manual',
    isChinese: true,
  } as const;

  function failedWith(job: Job, errorMessage: string) {
    return { ok: true, job: { ...job, status: 'translation_failed', errorMessage } };
  }

  it('a ready Job queued for translation enters translating with no progress yet', () => {
    expect(beginTranslationTransition(makeJob('queued_translation'), READY)).toEqual({
      ok: true,
      job: {
        ...makeJob('queued_translation'),
        status: 'translating',
        translationProgress: null,
        errorMessage: null,
      },
    });
  });

  it.each(statusesExcept('queued_translation'))('a %s Job cannot begin translating', (status) => {
    expect(beginTranslationTransition(makeJob(status), READY)).toEqual({
      ok: false,
      code: 'JOB_NOT_QUEUED_FOR_TRANSLATION',
      message: '任务已不在翻译队列中，不再开始翻译。',
    });
  });

  it.each([
    ['no Subtitle Track', null],
    ['a Chinese Subtitle', CHINESE],
  ] as const)('a Job with %s fails translation as not applicable', (_label, subtitleTrack) => {
    const job = { ...makeJob('queued_translation'), subtitleTrack };
    expect(beginTranslationTransition(job, READY)).toEqual(failedWith(job, '该任务未选择非中文字幕，无需执行翻译。'));
  });

  it('a Job fails translation with the missing-key prompt when DeepSeek is not configured', () => {
    const job = makeJob('queued_translation');
    expect(beginTranslationTransition(job, { translationConfigured: false, sourceSubtitleOnDisk: false })).toEqual(
      failedWith(job, '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。'),
    );
  });

  it('a Job whose begin facts could not be gathered fails translation with the reason', () => {
    const job = makeJob('queued_translation');
    expect(beginTranslationTransition(job, { unavailable: 'settings.json 读取失败' })).toEqual(
      failedWith(job, '翻译失败：settings.json 读取失败'),
    );
  });

  it.each([
    ['is not recorded', null, true],
    ['is gone from disk', `${FOLDER}/Translated Video [trVid000001].en.vtt`, false],
  ] as const)(
    'a Job whose Source Subtitle %s fails translation',
    (_label, sourceSubtitlePath, sourceSubtitleOnDisk) => {
      const base = makeJob('queued_translation');
      const job = { ...base, output: { ...base.output, sourceSubtitlePath } };
      expect(beginTranslationTransition(job, { translationConfigured: true, sourceSubtitleOnDisk })).toEqual(
        failedWith(job, '未找到本地原始字幕（Source Subtitle）文件，请点击「重试下载」重新获取视频与字幕。'),
      );
    },
  );
});

describe('translation stage progress', () => {
  const PROGRESS = { completedCues: 7, totalCues: 10 };

  it('a translating Job records the latest progress', () => {
    expect(translationProgressTransition(makeJob('translating'), PROGRESS)).toEqual({
      ok: true,
      job: { ...makeJob('translating'), translationProgress: PROGRESS },
    });
  });

  it.each(statusesExcept('translating'))('progress for a %s Job is refused', (status) => {
    expect(translationProgressTransition(makeJob(status), PROGRESS)).toEqual({
      ok: false,
      code: 'JOB_NOT_TRANSLATING',
      message: '任务已不在翻译中，翻译进度不再写入。',
    });
  });
});
