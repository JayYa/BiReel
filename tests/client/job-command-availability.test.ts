import { describe, expect, it } from 'vitest';
import { type OfferedJobCommands, offeredJobCommands } from '../../src/client/jobCommands.js';
import type { Job, JobStatus, SubtitleTrack } from '../../src/shared/types.js';

const VIDEO_FOLDER = '/downloads/Command Video [cmdVid00001]';

const ENGLISH_TRACK: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语 (en)',
  origin: 'manual',
  isChinese: false,
};

function makeJob(status: JobStatus, overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    videoId: 'cmdVid00001',
    canonicalUrl: 'https://www.youtube.com/watch?v=cmdVid00001',
    title: 'Command Video',
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 180,
    durationText: '03:00',
    qualityHeight: 1080,
    qualityLabel: '1080p',
    subtitleTrack: ENGLISH_TRACK,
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
      baseFileName: 'Command Video [cmdVid00001]',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: `${VIDEO_FOLDER}/source/Command Video [cmdVid00001].en.srt`,
      bilingualSubtitlePath: null,
    },
    errorMessage: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
    ...overrides,
  };
}

function summarize(offered: OfferedJobCommands): Record<string, string> {
  return Object.fromEntries(
    Object.entries(offered).map(([command, availability]) => [
      command,
      availability.disabled ? availability.reason.code : 'enabled',
    ]),
  );
}

const MISSING_KEY = 'MISSING_DEEPSEEK_API_KEY';

describe('Job Command availability', () => {
  it.each([
    ['queued_download', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['downloading', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['queued_translation', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['translating', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['queued_download', false, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['translating', false, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['completed', true, { retryTranslation: 'enabled', openVideoFolder: 'enabled', delete: 'enabled' }],
    ['completed', false, { retryTranslation: MISSING_KEY, openVideoFolder: 'enabled', delete: 'enabled' }],
    [
      'download_failed',
      true,
      { retryDownload: 'enabled', retryTranslation: 'enabled', openVideoFolder: 'enabled', delete: 'enabled' },
    ],
    [
      'download_failed',
      false,
      { retryDownload: MISSING_KEY, retryTranslation: MISSING_KEY, openVideoFolder: 'enabled', delete: 'enabled' },
    ],
    ['translation_failed', true, { retryTranslation: 'enabled', openVideoFolder: 'enabled', delete: 'enabled' }],
    ['translation_failed', false, { retryTranslation: MISSING_KEY, openVideoFolder: 'enabled', delete: 'enabled' }],
    [
      'cancelled',
      true,
      { retryDownload: 'enabled', retryTranslation: 'enabled', openVideoFolder: 'enabled', delete: 'enabled' },
    ],
    [
      'cancelled',
      false,
      { retryDownload: MISSING_KEY, retryTranslation: MISSING_KEY, openVideoFolder: 'enabled', delete: 'enabled' },
    ],
  ] as const)('a %s Job with translation configured=%s offers %o', (status, translationConfigured, expected) => {
    expect(summarize(offeredJobCommands(makeJob(status), translationConfigured))).toEqual(expected);
  });

  it.each([
    ['download_failed', true, { retryDownload: 'enabled', openVideoFolder: 'enabled', delete: 'enabled' }],
    ['download_failed', false, { retryDownload: 'enabled', openVideoFolder: 'enabled', delete: 'enabled' }],
    ['translation_failed', false, { openVideoFolder: 'enabled', delete: 'enabled' }],
  ] as const)(
    'a %s Job without subtitles needing translation (configured=%s) offers %o',
    (status, translationConfigured, expected) => {
      const job = makeJob(status, { subtitleTrack: null });
      expect(summarize(offeredJobCommands(job, translationConfigured))).toEqual(expected);
    },
  );

  it('does not offer retrying translation when the Source Subtitle was never downloaded', () => {
    const job = makeJob('download_failed', {
      output: { ...makeJob('download_failed').output, sourceSubtitlePath: null },
    });

    expect(summarize(offeredJobCommands(job, true))).toEqual({
      retryDownload: 'enabled',
      openVideoFolder: 'enabled',
      delete: 'enabled',
    });
  });

  it('does not offer opening the Video Folder before the Job has one', () => {
    const job = makeJob('queued_download', { output: { ...makeJob('queued_download').output, videoFolder: '' } });

    expect(summarize(offeredJobCommands(job, true))).toEqual({ cancel: 'enabled' });
  });

  it('explains a retry disabled by the missing DeepSeek API Key', () => {
    const offered = offeredJobCommands(makeJob('translation_failed'), false);

    expect(offered.retryTranslation).toMatchObject({ disabled: true, reason: { code: MISSING_KEY } });
    expect(offered.retryTranslation?.disabled && offered.retryTranslation.reason.message).toContain('DeepSeek API Key');
  });
});
