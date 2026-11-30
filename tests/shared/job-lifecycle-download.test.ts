import { describe, expect, it } from 'vitest';
import { downloadOutcomeTransition } from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';

const NOT_DOWNLOADING: JobStatus[] = [
  'queued_download',
  'queued_translation',
  'translating',
  'completed',
  'download_failed',
  'translation_failed',
  'cancelled',
];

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
    const result = downloadOutcomeTransition(
      makeJob(),
      { kind: 'no_subtitle', ...FOLDER, videoFilePath: VIDEO },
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
      { kind: 'failed', errorMessage: '下载失败：boom' },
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
      downloadOutcomeTransition(
        makeJob(status),
        { kind: 'no_subtitle', ...FOLDER, videoFilePath: VIDEO },
        NOW,
      ),
    ).toEqual({
      ok: false,
      code: 'JOB_NOT_DOWNLOADING',
      message: '任务已不在下载中，下载结果不再写入。',
    });
  });
});
