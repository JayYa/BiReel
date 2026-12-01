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

  it.each(statusesExcept('translating'))(
    'a completed translation is refused for a %s Job',
    (status) => {
      expect(translationOutcomeTransition(makeJob(status), completed, NOW)).toEqual(NOT_TRANSLATING);
    },
  );

  it.each(['queued_translation', 'translating'] as const)(
    'a failed translation marks a %s Job translation_failed with the error',
    (status) => {
      expect(translationOutcomeTransition(makeJob(status), failed, NOW)).toEqual({
        ok: true,
        job: { ...makeJob(status), status: 'translation_failed', errorMessage: 'DeepSeek 请求失败' },
      });
    },
  );

  it.each(statusesExcept('queued_translation', 'translating'))(
    'a failed translation is refused for a %s Job',
    (status) => {
      expect(translationOutcomeTransition(makeJob(status), failed, NOW)).toEqual(NOT_TRANSLATING);
    },
  );
});

describe('translation stage begin', () => {
  it('a Job queued for translation enters translating with zero of the total cues done', () => {
    expect(beginTranslationTransition(makeJob('queued_translation'), 42)).toEqual({
      ok: true,
      job: {
        ...makeJob('queued_translation'),
        status: 'translating',
        translationProgress: { completedCues: 0, totalCues: 42 },
        errorMessage: null,
      },
    });
  });

  it.each(statusesExcept('queued_translation'))('a %s Job cannot begin translating', (status) => {
    expect(beginTranslationTransition(makeJob(status), 42)).toEqual({
      ok: false,
      code: 'JOB_NOT_QUEUED_FOR_TRANSLATION',
      message: '任务已不在翻译队列中，不再开始翻译。',
    });
  });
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
