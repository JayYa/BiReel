import { describe, expect, it } from 'vitest';
import {
  canRetryDownload,
  createJobTransition,
  retryDownloadTransition,
  translationKeyCheck,
} from '../../src/shared/jobLifecycle.js';
import type {
  CreateJobRequest,
  Job,
  JobStatus,
  SubtitleTrack,
} from '../../src/shared/types.js';

const MISSING_KEY = {
  ok: false,
  code: 'MISSING_DEEPSEEK_API_KEY',
  message:
    '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。',
};

const RETRY_NOT_ALLOWED = {
  ok: false,
  code: 'JOB_RETRY_DOWNLOAD_NOT_ALLOWED',
  message: '仅支持对「下载失败」或「已取消」的任务重试下载。',
};

function track(isChinese: boolean): SubtitleTrack {
  return {
    id: isChinese ? 'manual:zh-Hans' : 'manual:en',
    languageCode: isChinese ? 'zh-Hans' : 'en',
    languageName: isChinese ? '中文（简体）' : 'English',
    origin: 'manual',
    isChinese,
  };
}

const TRACKS: Array<[string, SubtitleTrack | null]> = [
  ['no subtitle', null],
  ['a Chinese subtitle', track(true)],
  ['a non-Chinese subtitle', track(false)],
];

const LAYOUT = {
  videoFolder: '/downloads/New Title [lcVid000001]',
  baseFileName: 'New Title [lcVid000001]',
};

const EMPTY_OUTPUT = {
  videoFolder: '/downloads/New Title [lcVid000001]',
  baseFileName: 'New Title [lcVid000001]',
  videoFilePath: null,
  chineseSubtitlePath: null,
  sourceSubtitlePath: null,
  bilingualSubtitlePath: null,
};

const EMPTY_PROGRESS = {
  percent: null,
  speedText: null,
  totalSizeText: null,
  downloadedText: null,
  etaText: null,
};

function request(subtitleTrack: SubtitleTrack | null): CreateJobRequest {
  return {
    video: {
      videoId: 'lcVid000001',
      canonicalUrl: 'https://www.youtube.com/watch?v=lcVid000001',
      originalUrl: 'https://youtu.be/lcVid000001',
      strippedPlaylist: false,
      title: 'New Title',
      channel: 'Channel',
      thumbnailUrl: null,
      durationSeconds: null,
      durationText: '',
      qualities: [],
      defaultQualityHeight: null,
      subtitleTracks: [],
      defaultSubtitleTrackId: null,
    },
    qualityHeight: 720,
    subtitleTrack,
  };
}

function existingJob(status: JobStatus, subtitleTrack: SubtitleTrack | null): Job {
  return {
    id: 'job-1',
    videoId: 'lcVid000001',
    canonicalUrl: 'https://www.youtube.com/watch?v=lcVid000001',
    title: 'New Title',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 180,
    durationText: '03:00',
    qualityHeight: 1080,
    qualityLabel: '1080p',
    subtitleTrack,
    status,
    downloadProgress: { ...EMPTY_PROGRESS, percent: 42, speedText: '1 MiB/s' },
    translationProgress: { completedCues: 10, totalCues: 30 },
    output: {
      videoFolder: '/old/folder',
      baseFileName: 'Old Title [lcVid000001]',
      videoFilePath: '/old/folder/video.mp4',
      chineseSubtitlePath: '/old/folder/video.zh.srt',
      sourceSubtitlePath: '/old/folder/source.srt',
      bilingualSubtitlePath: '/old/folder/bilingual.srt',
    },
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:05:00.000Z',
  };
}

const ALL_STATUSES: JobStatus[] = [
  'queued_download',
  'downloading',
  'queued_translation',
  'translating',
  'completed',
  'download_failed',
  'translation_failed',
  'cancelled',
];
const RETRYABLE: JobStatus[] = ['download_failed', 'cancelled'];
const NOT_RETRYABLE = ALL_STATUSES.filter((status) => !RETRYABLE.includes(status));

function needsKey(subtitleTrack: SubtitleTrack | null, translationConfigured: boolean): boolean {
  return subtitleTrack?.isChinese === false && !translationConfigured;
}

const CREATE_CASES = TRACKS.flatMap(([label, subtitleTrack]) =>
  [true, false].map((translationConfigured) => ({ label, subtitleTrack, translationConfigured })),
);

describe('Creating a Job', () => {
  it.each(CREATE_CASES)(
    'with $label and translationConfigured=$translationConfigured',
    ({ subtitleTrack, translationConfigured }) => {
      const result = createJobTransition({
        id: 'new-job',
        now: '2026-02-02T00:00:00.000Z',
        request: request(subtitleTrack),
        layout: LAYOUT,
        translationConfigured,
      });

      if (needsKey(subtitleTrack, translationConfigured)) {
        expect(result).toEqual(MISSING_KEY);
        return;
      }
      expect(result).toEqual({
        ok: true,
        job: {
          id: 'new-job',
          videoId: 'lcVid000001',
          canonicalUrl: 'https://www.youtube.com/watch?v=lcVid000001',
          title: 'New Title',
          channel: 'Channel',
          thumbnailUrl: null,
          durationSeconds: null,
          durationText: '未知时长',
          qualityHeight: 720,
          qualityLabel: '720p',
          subtitleTrack,
          status: 'queued_download',
          downloadProgress: EMPTY_PROGRESS,
          translationProgress: null,
          output: EMPTY_OUTPUT,
          errorMessage: null,
          createdAt: '2026-02-02T00:00:00.000Z',
          updatedAt: '2026-02-02T00:00:00.000Z',
          completedAt: null,
        },
      });
    },
  );
});

const RETRY_CASES = ALL_STATUSES.flatMap((status) =>
  CREATE_CASES.map((c) => ({ status, ...c })),
);

describe('Retrying a download', () => {
  it.each(RETRY_CASES)(
    'of a $status Job with $label and translationConfigured=$translationConfigured',
    ({ status, subtitleTrack, translationConfigured }) => {
      const job = existingJob(status, subtitleTrack);
      const result = retryDownloadTransition(job, { layout: LAYOUT, translationConfigured });

      if (!RETRYABLE.includes(status)) {
        expect(result).toEqual(RETRY_NOT_ALLOWED);
        return;
      }
      if (needsKey(subtitleTrack, translationConfigured)) {
        expect(result).toEqual(MISSING_KEY);
        return;
      }
      expect(result).toEqual({
        ok: true,
        job: {
          ...job,
          status: 'queued_download',
          errorMessage: null,
          completedAt: null,
          downloadProgress: EMPTY_PROGRESS,
          translationProgress: null,
          output: EMPTY_OUTPUT,
        },
      });
    },
  );

  it.each(RETRYABLE)('is offered for a %s Job', (status) => {
    expect(canRetryDownload(existingJob(status, null))).toBe(true);
  });

  it.each(NOT_RETRYABLE)('is not offered for a %s Job', (status) => {
    expect(canRetryDownload(existingJob(status, null))).toBe(false);
  });
});

describe('Translation key check', () => {
  it.each(CREATE_CASES)(
    'for $label with translationConfigured=$translationConfigured',
    ({ subtitleTrack, translationConfigured }) => {
      expect(translationKeyCheck(subtitleTrack, translationConfigured)).toEqual(
        needsKey(subtitleTrack, translationConfigured) ? MISSING_KEY : null,
      );
    },
  );
});
