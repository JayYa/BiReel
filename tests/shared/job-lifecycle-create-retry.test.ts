import { describe, expect, it } from 'vitest';
import {
  createJobTransition,
  retryDownloadCheck,
  retryDownloadTransition,
  translationKeyCheck,
} from '../../src/shared/jobLifecycle.js';
import type {
  CreateJobRequest,
  Job,
  JobStatus,
  SubtitleTrack,
} from '../../src/shared/types.js';
import { statusesExcept } from '../helpers/jobStatuses.js';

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

const RETRYABLE: JobStatus[] = ['download_failed', 'cancelled'];
const NOT_RETRYABLE = statusesExcept(...RETRYABLE);

const NO_TRANSLATION_TRACKS = TRACKS.filter(([, subtitleTrack]) => !subtitleTrack || subtitleTrack.isChinese);
const NON_CHINESE = track(false);

function newJob(subtitleTrack: SubtitleTrack | null, translationConfigured: boolean) {
  return createJobTransition({
    id: 'new-job',
    now: '2026-02-02T00:00:00.000Z',
    request: request(subtitleTrack),
    layout: LAYOUT,
    translationConfigured,
  });
}

function queuedNewJob(subtitleTrack: SubtitleTrack | null): Job {
  return {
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
  };
}

describe('Creating a Job', () => {
  it.each(NO_TRANSLATION_TRACKS)(
    'with %s is queued for download whether or not DeepSeek is configured',
    (_label, subtitleTrack) => {
      for (const translationConfigured of [true, false]) {
        expect(newJob(subtitleTrack, translationConfigured)).toEqual({
          ok: true,
          job: queuedNewJob(subtitleTrack),
        });
      }
    },
  );

  it('with a non-Chinese subtitle is queued for download once DeepSeek is configured', () => {
    expect(newJob(NON_CHINESE, true)).toEqual({ ok: true, job: queuedNewJob(NON_CHINESE) });
  });

  it('with a non-Chinese subtitle is refused while no DeepSeek key is configured', () => {
    expect(newJob(NON_CHINESE, false)).toEqual(MISSING_KEY);
  });
});

function requeuedForDownload(job: Job): Job {
  return {
    ...job,
    status: 'queued_download',
    errorMessage: null,
    completedAt: null,
    downloadProgress: EMPTY_PROGRESS,
    translationProgress: null,
    output: EMPTY_OUTPUT,
  };
}

describe('Retrying a download', () => {
  it.each(RETRYABLE)(
    'of a %s Job re-queues it with a fresh Video Folder output and no leftover progress',
    (status) => {
      for (const [, subtitleTrack] of NO_TRANSLATION_TRACKS) {
        const job = existingJob(status, subtitleTrack);
        expect(retryDownloadCheck(job, { translationConfigured: false })).toEqual({ ok: true });
        expect(retryDownloadTransition(job, { translationConfigured: false }, LAYOUT)).toEqual({
          ok: true,
          job: requeuedForDownload(job),
        });
      }
      const nonChinese = existingJob(status, NON_CHINESE);
      expect(retryDownloadTransition(nonChinese, { translationConfigured: true }, LAYOUT)).toEqual({
        ok: true,
        job: requeuedForDownload(nonChinese),
      });
    },
  );

  it.each(RETRYABLE)(
    'of a %s Job with a non-Chinese subtitle is refused while no DeepSeek key is configured',
    (status) => {
      const job = existingJob(status, NON_CHINESE);
      expect(retryDownloadCheck(job, { translationConfigured: false })).toEqual(MISSING_KEY);
      expect(retryDownloadTransition(job, { translationConfigured: false }, LAYOUT)).toEqual(MISSING_KEY);
    },
  );

  it.each(NOT_RETRYABLE)(
    'of a %s Job is refused as not retryable, even before the missing DeepSeek key',
    (status) => {
      const job = existingJob(status, NON_CHINESE);
      expect(retryDownloadCheck(job, { translationConfigured: false })).toEqual(RETRY_NOT_ALLOWED);
      expect(retryDownloadTransition(job, { translationConfigured: true }, LAYOUT)).toEqual(
        RETRY_NOT_ALLOWED,
      );
    },
  );
});

describe('Translation key check', () => {
  it.each(NO_TRANSLATION_TRACKS)('lets a Job with %s through without a DeepSeek key', (_label, subtitleTrack) => {
    expect(translationKeyCheck(subtitleTrack, false)).toBeNull();
  });

  it('lets a non-Chinese subtitle through once DeepSeek is configured', () => {
    expect(translationKeyCheck(NON_CHINESE, true)).toBeNull();
  });

  it('refuses a non-Chinese subtitle while no DeepSeek key is configured', () => {
    expect(translationKeyCheck(NON_CHINESE, false)).toEqual(MISSING_KEY);
  });
});
