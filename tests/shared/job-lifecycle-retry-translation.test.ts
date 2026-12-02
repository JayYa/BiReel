import { describe, expect, it } from 'vitest';
import { retryTranslationTransition } from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus, SubtitleTrack } from '../../src/shared/types.js';
import { ACTIVE_JOB_STATUSES, FINISHED_JOB_STATUSES } from '../helpers/jobStatuses.js';

const ENGLISH: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语 (en)',
  origin: 'manual',
  isChinese: false,
};

const CHINESE: SubtitleTrack = {
  id: 'manual:zh-Hans',
  languageCode: 'zh-Hans',
  languageName: '中文（简体） (zh-Hans)',
  origin: 'manual',
  isChinese: true,
};

function makeJob(status: JobStatus, subtitleTrack: SubtitleTrack | null): Job {
  return {
    id: 'job-1',
    videoId: 'lcVid000001',
    canonicalUrl: 'https://www.youtube.com/watch?v=lcVid000001',
    title: 'Lifecycle Video',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 180,
    durationText: '03:00',
    qualityHeight: 1080,
    qualityLabel: '1080p',
    subtitleTrack,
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
      videoFolder: '/downloads/Lifecycle Video [lcVid000001]',
      baseFileName: 'Lifecycle Video [lcVid000001]',
      videoFilePath: '/downloads/Lifecycle Video [lcVid000001]/Lifecycle Video [lcVid000001].mp4',
      chineseSubtitlePath: null,
      sourceSubtitlePath: '/downloads/Lifecycle Video [lcVid000001]/source/Lifecycle Video [lcVid000001].en.srt',
      bilingualSubtitlePath: null,
    },
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:05:00.000Z',
    revision: 0,
  };
}

const TRACKS: [string, SubtitleTrack | null][] = [
  ['no Subtitle Track', null],
  ['a Chinese Subtitle', CHINESE],
  ['a non-Chinese Subtitle Track', ENGLISH],
];
const CONFIGURED = [true, false];

const MISSING_KEY_MESSAGE = '尚未配置 DeepSeek API Key，无法重试翻译。请先前往「设置」页填写并保存 DeepSeek API Key。';

describe('Job lifecycle: retry translation', () => {
  describe.each(ACTIVE_JOB_STATUSES)('a %s Job', (status) => {
    it.each(TRACKS.flatMap(([label, track]) => CONFIGURED.map((c) => [label, track, c] as const)))(
      'with %s is refused while it is still running (DeepSeek configured: %s)',
      (_label, track, translationConfigured) => {
        expect(
          retryTranslationTransition(makeJob(status, track), { translationConfigured, sourceSubtitleOnDisk: true }),
        ).toEqual({
          ok: false,
          code: 'JOB_IS_ACTIVE',
          message: '任务正在进行中，无法重试翻译。',
        });
      },
    );
  });

  describe.each(FINISHED_JOB_STATUSES)('a %s Job', (status) => {
    it.each(TRACKS.slice(0, 2).flatMap(([label, track]) => CONFIGURED.map((c) => [label, track, c] as const)))(
      'with %s is refused as having nothing to translate (DeepSeek configured: %s)',
      (_label, track, translationConfigured) => {
        expect(
          retryTranslationTransition(makeJob(status, track), { translationConfigured, sourceSubtitleOnDisk: true }),
        ).toEqual({
          ok: false,
          code: 'TRANSLATION_NOT_APPLICABLE',
          message: '该任务未选择非中文字幕，无需执行翻译。',
        });
      },
    );

    it('with a non-Chinese Subtitle Track is refused until DeepSeek is configured', () => {
      expect(
        retryTranslationTransition(makeJob(status, ENGLISH), {
          translationConfigured: false,
          sourceSubtitleOnDisk: true,
        }),
      ).toEqual({ ok: false, code: 'MISSING_DEEPSEEK_API_KEY', message: MISSING_KEY_MESSAGE });
    });

    it('with a non-Chinese Subtitle Track but no Source Subtitle is refused until the download is retried', () => {
      const job = makeJob(status, ENGLISH);
      job.output.sourceSubtitlePath = null;
      expect(retryTranslationTransition(job, { translationConfigured: true, sourceSubtitleOnDisk: true })).toEqual({
        ok: false,
        code: 'SOURCE_SUBTITLE_MISSING',
        message: '未找到本地原始字幕（Source Subtitle）文件，请点击「重试下载」重新获取视频与字幕。',
      });
    });

    it('with a non-Chinese Subtitle Track whose Source Subtitle is gone from disk is refused until the download is retried', () => {
      const job = makeJob(status, ENGLISH);
      expect(retryTranslationTransition(job, { translationConfigured: true, sourceSubtitleOnDisk: false })).toEqual({
        ok: false,
        code: 'SOURCE_SUBTITLE_MISSING',
        message:
          '本地原始字幕（Source Subtitle）文件缺失或为空（/downloads/Lifecycle Video [lcVid000001]/source/Lifecycle Video [lcVid000001].en.srt），请点击「重试下载」重新获取。',
      });
    });

    it('reports the missing DeepSeek API Key before a Source Subtitle missing from disk', () => {
      expect(
        retryTranslationTransition(makeJob(status, ENGLISH), {
          translationConfigured: false,
          sourceSubtitleOnDisk: false,
        }),
      ).toEqual({ ok: false, code: 'MISSING_DEEPSEEK_API_KEY', message: MISSING_KEY_MESSAGE });
    });

    it('with a non-Chinese Subtitle Track is re-queued for translation, keeping video and Source Subtitle', () => {
      const job = makeJob(status, ENGLISH);
      expect(retryTranslationTransition(job, { translationConfigured: true, sourceSubtitleOnDisk: true })).toEqual({
        ok: true,
        job: {
          ...job,
          status: 'queued_translation',
          errorMessage: null,
          completedAt: null,
          translationProgress: null,
        },
      });
    });
  });
});
