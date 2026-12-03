import { describe, expect, it } from 'vitest';
import {
  beginDownloadTransition,
  downloadOutcomeTransition,
  downloadProgressTransition,
} from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';
import { statusesExcept } from '../helpers/jobStatuses.js';

const NOT_DOWNLOADING = statusesExcept('downloading');
const NOT_QUEUED_FOR_DOWNLOAD = statusesExcept('queued_download');

const NOW = '2026-02-02T12:00:00.000Z';
const FOLDER = { videoFolder: '/downloads/Clip [dlVid000001]', baseFileName: 'Clip [dlVid000001]' };
const VIDEO = '/downloads/Clip [dlVid000001]/Clip [dlVid000001].mp4';

function makeJob(status: JobStatus = 'downloading'): Job {
  return {
    id: 'job-1',
    videoId: 'dlVid000001',
    canonicalUrl: 'https://www.youtube.com/watch?v=dlVid000001',
    title: 'Clip',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 60,
    durationText: '01:00',
    qualityHeight: 720,
    qualityLabel: '720p',
    subtitleTrack: null,
    status,
    downloadProgress: {
      percent: 87.5,
      speedText: '2.0MiB/s',
      totalSizeText: '10.0MiB',
      downloadedText: null,
      etaText: '00:01',
    },
    translationProgress: null,
    output: {
      videoFolder: '/downloads/old',
      baseFileName: 'old',
      videoFilePath: '/downloads/old/old.mkv',
      chineseSubtitlePath: '/downloads/old/old.srt',
      sourceSubtitlePath: '/downloads/old/source/old.en.srt',
      bilingualSubtitlePath: '/downloads/old/old.ass',
    },
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
  };
}

const FINISHED_PROGRESS = {
  percent: 100,
  speedText: '2.0MiB/s',
  totalSizeText: '10.0MiB',
  downloadedText: null,
  etaText: '00:01',
};

describe('Download stage outcome', () => {
  it('a download without a Subtitle Track completes with only the video', () => {
    const result = downloadOutcomeTransition(makeJob(), { kind: 'no_subtitle', ...FOLDER, videoFilePath: VIDEO }, NOW);
    expect(result).toEqual({
      ok: true,
      job: {
        ...makeJob(),
        status: 'completed',
        downloadProgress: FINISHED_PROGRESS,
        output: {
          ...FOLDER,
          videoFilePath: VIDEO,
          chineseSubtitlePath: null,
          sourceSubtitlePath: null,
          bilingualSubtitlePath: null,
        },
        errorMessage: null,
        completedAt: NOW,
      },
    });
  });

  it('a download with a Chinese Subtitle completes with the video and Chinese subtitle', () => {
    const chineseSubtitlePath = '/downloads/Clip [dlVid000001]/Clip [dlVid000001].srt';
    const result = downloadOutcomeTransition(
      makeJob(),
      { kind: 'chinese', ...FOLDER, videoFilePath: VIDEO, chineseSubtitlePath },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      job: {
        ...makeJob(),
        status: 'completed',
        downloadProgress: FINISHED_PROGRESS,
        output: {
          ...FOLDER,
          videoFilePath: VIDEO,
          chineseSubtitlePath,
          sourceSubtitlePath: null,
          bilingualSubtitlePath: null,
        },
        errorMessage: null,
        completedAt: NOW,
      },
    });
  });

  it('a download with a Source Subtitle is queued for translation without completing', () => {
    const sourceSubtitlePath = '/downloads/Clip [dlVid000001]/source/Clip [dlVid000001].en.srt';
    const result = downloadOutcomeTransition(
      makeJob(),
      { kind: 'source_subtitle', ...FOLDER, videoFilePath: VIDEO, sourceSubtitlePath },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      job: {
        ...makeJob(),
        status: 'queued_translation',
        downloadProgress: FINISHED_PROGRESS,
        output: {
          ...FOLDER,
          videoFilePath: VIDEO,
          chineseSubtitlePath: null,
          sourceSubtitlePath,
          bilingualSubtitlePath: null,
        },
        errorMessage: null,
        completedAt: null,
      },
    });
  });

  it('a failed download records the error and leaves output and progress untouched', () => {
    const result = downloadOutcomeTransition(
      makeJob(),
      { kind: 'failed', errorMessage: '下载失败：boom', produced: null },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      job: { ...makeJob(), status: 'download_failed', errorMessage: '下载失败：boom' },
    });
  });

  it('a download that produced the video but lost its subtitle fails and keeps the video path', () => {
    const result = downloadOutcomeTransition(
      makeJob(),
      {
        kind: 'failed',
        errorMessage: '未找到下载的字幕文件（en），请重试或更换字幕轨道。',
        produced: { ...FOLDER, videoFilePath: VIDEO },
      },
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      job: {
        ...makeJob(),
        status: 'download_failed',
        output: { ...makeJob().output, ...FOLDER, videoFilePath: VIDEO },
        errorMessage: '未找到下载的字幕文件（en），请重试或更换字幕轨道。',
      },
    });
  });

  it.each(NOT_DOWNLOADING)('a download outcome for a %s Job is refused', (status) => {
    expect(
      downloadOutcomeTransition(makeJob(status), { kind: 'no_subtitle', ...FOLDER, videoFilePath: VIDEO }, NOW),
    ).toEqual({
      ok: false,
      code: 'JOB_NOT_DOWNLOADING',
      message: '任务已不在下载中，下载结果不再写入。',
    });
  });
});

describe('Download stage begin', () => {
  const NEW_FOLDER = { videoFolder: '/elsewhere/Clip [dlVid000001]', baseFileName: 'Clip [dlVid000001]' };
  const usableDir = { downloadDir: { ok: true as const, path: '/elsewhere' } };
  const resolveLayout = (downloadDir: string) =>
    downloadDir === '/elsewhere' ? NEW_FOLDER : { videoFolder: 'wrong', baseFileName: 'wrong' };

  it('a queued download enters downloading at the Video Folder resolved from the current download directory', () => {
    expect(beginDownloadTransition(makeJob('queued_download'), usableDir, resolveLayout)).toEqual({
      ok: true,
      job: {
        ...makeJob(),
        status: 'downloading',
        downloadProgress: {
          percent: 0,
          speedText: null,
          totalSizeText: null,
          downloadedText: null,
          etaText: null,
        },
        output: {
          ...NEW_FOLDER,
          videoFilePath: null,
          chineseSubtitlePath: null,
          sourceSubtitlePath: null,
          bilingualSubtitlePath: null,
        },
        errorMessage: null,
      },
    });
  });

  it('a queued download whose download directory became unusable fails with the directory check message', () => {
    const unusable = { downloadDir: { ok: false as const, message: '默认下载路径不可用' } };
    expect(beginDownloadTransition(makeJob('queued_download'), unusable, resolveLayout)).toEqual({
      ok: true,
      job: {
        ...makeJob('queued_download'),
        status: 'download_failed',
        errorMessage: '默认下载路径不可用',
      },
    });
  });

  it('a queued download whose begin facts could not be gathered fails with the reason', () => {
    expect(
      beginDownloadTransition(makeJob('queued_download'), { unavailable: 'settings.json 读取失败' }, resolveLayout),
    ).toEqual({
      ok: true,
      job: {
        ...makeJob('queued_download'),
        status: 'download_failed',
        errorMessage: '下载失败：settings.json 读取失败',
      },
    });
  });

  it.each(NOT_QUEUED_FOR_DOWNLOAD)('a %s Job cannot begin downloading', (status) => {
    expect(beginDownloadTransition(makeJob(status), usableDir, resolveLayout)).toEqual({
      ok: false,
      code: 'JOB_NOT_QUEUED_FOR_DOWNLOAD',
      message: '任务已不在下载队列中，不再开始下载。',
    });
  });
});

describe('Download stage progress', () => {
  const PROGRESS = {
    percent: 42.5,
    speedText: '3.0MiB/s',
    totalSizeText: '20.0MiB',
    downloadedText: null,
    etaText: '00:05',
  };

  it('a downloading Job records the latest progress', () => {
    expect(downloadProgressTransition(makeJob(), PROGRESS)).toEqual({
      ok: true,
      job: { ...makeJob(), downloadProgress: PROGRESS },
    });
  });

  it.each(NOT_DOWNLOADING)('progress for a %s Job is refused', (status) => {
    expect(downloadProgressTransition(makeJob(status), PROGRESS)).toEqual({
      ok: false,
      code: 'JOB_NOT_DOWNLOADING',
      message: '任务已不在下载中，下载进度不再写入。',
    });
  });
});
