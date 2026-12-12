import { beforeAll, describe, expect, it } from 'vitest';
import type { AppStore, OfferedJobCommands } from '../../src/client/appStore/index.js';
import type { Job, JobStatus, SubtitleTrack } from '../../src/shared/types.js';
import { loadedStore } from '../helpers/appStoreHarness.js';
import { makeSettings } from '../helpers/fakeAppStoreApi.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';

let configuredStore: AppStore | null = null;
let unconfiguredStore: AppStore | null = null;

function offeredJobCommands(job: Job, translationConfigured: boolean): OfferedJobCommands {
  const store = translationConfigured ? configuredStore : unconfiguredStore;
  if (!store) throw new Error('expected AppStore fixtures to be initialized');
  return store.offeredJobCommandsFor(job);
}

const ENGLISH_TRACK: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语 (en)',
  origin: 'manual',
  isChinese: false,
};

function makeJob(status: JobStatus, overrides: Partial<Job> = {}): Job {
  const job = makeSeedJob({
    id: 'job-1',
    videoId: 'cmdVid00001',
    defaultDownloadDir: '/downloads',
    title: 'Command Video',
    status,
    subtitleTrack: ENGLISH_TRACK,
  });
  const sourceSubtitlePath = `${job.output.videoFolder}/source/Command Video [cmdVid00001].en.srt`;
  return { ...job, output: { ...job.output, sourceSubtitlePath }, ...overrides };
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
  beforeAll(async () => {
    configuredStore = (await loadedStore({ settings: makeSettings({ translationConfigured: true }) })).store;
    unconfiguredStore = (await loadedStore({ settings: makeSettings({ translationConfigured: false }) })).store;
  });

  it.each([
    ['queued_download', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['downloading', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['queued_translation', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['translating', true, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['queued_download', false, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['downloading', false, { cancel: 'enabled', openVideoFolder: 'enabled' }],
    ['queued_translation', false, { cancel: 'enabled', openVideoFolder: 'enabled' }],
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
