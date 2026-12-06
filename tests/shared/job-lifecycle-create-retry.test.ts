import { describe, expect, it } from 'vitest';
import {
  createJobTransition,
  retryDownloadTransition,
  type DownloadDirCheck,
  type DownloadFacts,
} from '../../src/shared/jobLifecycle.js';
import type { CreateJobRequest, Job, JobStatus, SubtitleTrack, VideoQuality } from '../../src/shared/types.js';

const MISSING_KEY = {
  ok: false,
  code: 'MISSING_DEEPSEEK_API_KEY',
  message: '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。',
};

const DIR_MESSAGE = '默认下载路径指向的不是文件夹（/downloads），请前往「设置」页重新选择有效的默认下载目录。';

const DIR_INVALID = { ok: false, code: 'INVALID_DOWNLOAD_DIR', message: DIR_MESSAGE };

const VALID_DIR: DownloadDirCheck = { ok: true, path: '/downloads' };
const INVALID_DIR: DownloadDirCheck = { ok: false, message: DIR_MESSAGE };

function facts(translationConfigured: boolean, downloadDir = VALID_DIR): DownloadFacts {
  return { translationConfigured, downloadDir };
}

function resolveLayout(downloadDir: string) {
  return downloadDir === '/downloads' ? LAYOUT : { videoFolder: 'wrong', baseFileName: 'wrong' };
}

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

function request(subtitleTrack: SubtitleTrack | null, qualities: VideoQuality[] = []): CreateJobRequest {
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
      qualities,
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
    orientation: 'landscape',
    subtitleTrack,
    status,
    downloadProgress: { ...EMPTY_PROGRESS, percent: 42, speedText: '1 MiB/s' },
    translationProgress: { phase: 'translating', completedCues: 10, totalCues: 30 },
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
    revision: 0,
  };
}

const RETRYABLE: JobStatus[] = ['download_failed', 'cancelled'];
const NOT_RETRYABLE: JobStatus[] = ['downloading', 'completed'];

const NO_TRANSLATION_TRACKS = TRACKS.filter(([, subtitleTrack]) => !subtitleTrack || subtitleTrack.isChinese);
const NON_CHINESE = track(false);

function newJob(subtitleTrack: SubtitleTrack | null, translationConfigured: boolean, downloadDir = VALID_DIR) {
  return createJobTransition({
    id: 'new-job',
    now: '2026-02-02T00:00:00.000Z',
    request: request(subtitleTrack),
    facts: facts(translationConfigured, downloadDir),
    resolveLayout,
  });
}

function retry(job: Job, translationConfigured: boolean, downloadDir = VALID_DIR) {
  return retryDownloadTransition(job, facts(translationConfigured, downloadDir), resolveLayout);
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
    orientation: 'landscape',
    subtitleTrack,
    status: 'queued_download',
    downloadProgress: EMPTY_PROGRESS,
    translationProgress: null,
    output: EMPTY_OUTPUT,
    errorMessage: null,
    createdAt: '2026-02-02T00:00:00.000Z',
    updatedAt: '2026-02-02T00:00:00.000Z',
    completedAt: null,
    revision: 0,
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

  it.each([
    ['portrait', 'portrait', 720],
    ['landscape', 'landscape', 720],
    ['landscape', 'portrait', 1080],
  ] as const)('is %s when the 720p Job is offered a %s Video Quality at %ip', (expected, orientation, height) => {
    const quality = (h: number, o: VideoQuality['orientation']): VideoQuality => ({
      height: h,
      orientation: o,
      label: `${h}p`,
      fps: 30,
      estimatedSizeBytes: null,
      estimatedSizeText: null,
    });
    const created = createJobTransition({
      id: 'new-job',
      now: '2026-02-02T00:00:00.000Z',
      request: request(null, [quality(height, orientation), quality(480, 'portrait')]),
      facts: facts(true),
      resolveLayout,
    });

    expect(created).toMatchObject({ ok: true, job: { orientation: expected } });
  });

  it('with a non-Chinese subtitle is refused while no DeepSeek key is configured', () => {
    expect(newJob(NON_CHINESE, false)).toEqual(MISSING_KEY);
  });

  it('with a non-Chinese subtitle is refused with the download directory message when the directory is invalid', () => {
    expect(newJob(NON_CHINESE, true, INVALID_DIR)).toEqual(DIR_INVALID);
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
  it.each(RETRYABLE)('of a %s Job re-queues it with a fresh Video Folder output and no leftover progress', (status) => {
    for (const [, subtitleTrack] of NO_TRANSLATION_TRACKS) {
      const job = existingJob(status, subtitleTrack);
      expect(retry(job, false)).toEqual({ ok: true, job: requeuedForDownload(job) });
    }
    const nonChinese = existingJob(status, NON_CHINESE);
    expect(retry(nonChinese, true)).toEqual({ ok: true, job: requeuedForDownload(nonChinese) });
  });

  it('of a cancelled Job with a non-Chinese subtitle is refused while no DeepSeek key is configured', () => {
    expect(retry(existingJob('cancelled', NON_CHINESE), false)).toEqual(MISSING_KEY);
  });

  it('of a download_failed Job is refused with the download directory message when the directory is invalid', () => {
    expect(retry(existingJob('download_failed', null), true, INVALID_DIR)).toEqual(DIR_INVALID);
  });

  it.each(NOT_RETRYABLE)(
    'of a %s Job is refused as not retryable, before a missing key or an invalid directory',
    (status) => {
      const job = existingJob(status, NON_CHINESE);
      expect(retry(job, true)).toEqual(RETRY_NOT_ALLOWED);
      expect(retry(job, false, INVALID_DIR)).toEqual(RETRY_NOT_ALLOWED);
    },
  );
});
