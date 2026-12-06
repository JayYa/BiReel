import { describe, expect, it } from 'vitest';
import {
  openVideoFolderTransition,
  optimisticClientFacts,
  retryDownloadTransition,
  retryTranslationTransition,
} from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';

const VIDEO_FOLDER = '/downloads/Lifecycle Video [lcVid000001]';

function makeJob(status: JobStatus): Job {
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
    orientation: 'landscape',
    subtitleTrack: {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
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
    translationProgress: null,
    output: {
      videoFolder: VIDEO_FOLDER,
      baseFileName: 'Lifecycle Video [lcVid000001]',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: `${VIDEO_FOLDER}/source/Lifecycle Video [lcVid000001].en.srt`,
      bilingualSubtitlePath: null,
    },
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
  };
}

describe('Job lifecycle: optimistic client facts', () => {
  it('assume the server-side disk and download directory checks pass, leaving the server as the backstop', () => {
    const job = makeJob('translation_failed');
    const { facts } = optimisticClientFacts(job, true);

    expect(retryTranslationTransition(job, facts).ok).toBe(true);
    expect(openVideoFolderTransition(job, facts).ok).toBe(true);
  });

  it('keep the Job in its current Video Folder when previewing a download retry', () => {
    const job = makeJob('download_failed');
    const { facts, resolveLayout } = optimisticClientFacts(job, true);

    const retried = retryDownloadTransition(job, facts, resolveLayout);

    expect(retried.ok && retried.job.output.videoFolder).toBe(VIDEO_FOLDER);
  });

  it('still report the DeepSeek API Key the client knows to be missing', () => {
    const job = makeJob('translation_failed');
    const { facts } = optimisticClientFacts(job, false);

    expect(retryTranslationTransition(job, facts)).toMatchObject({
      ok: false,
      code: 'MISSING_DEEPSEEK_API_KEY',
    });
  });
});
