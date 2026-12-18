import { describe, expect, it } from 'vitest';
import { makeEnglishTrack, makeSourceVideo } from '../helpers/lifecycleJobs.js';
import { previewJobCommands, previewStartDownload } from '../../src/shared/jobCommandPreview.js';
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

describe('Job Command preview', () => {
  it('offers translation retry and folder access before server disk checks', () => {
    expect(previewJobCommands(makeJob('translation_failed'), true)).toEqual({
      retryTranslation: { disabled: false },
      openVideoFolder: { disabled: false },
      delete: { disabled: false },
    });
  });

  it('offers cancellation while inspecting and retry or deletion after inspection fails', () => {
    expect(previewJobCommands(makeJob('inspecting'), false)).toEqual({ cancel: { disabled: false } });
    expect(previewJobCommands(makeJob('inspection_failed'), false)).toEqual({
      retryInspection: { disabled: false },
      delete: { disabled: false },
    });
  });

  it('allows a download retry with a configured key', () => {
    expect(previewJobCommands(makeJob('download_failed'), true).retryDownload).toEqual({ disabled: false });
  });

  it('shows disabled retries with a settings notice when translation needs a key', () => {
    const blocked = { disabled: true, notice: { needsSettingsFix: true } };
    expect(previewJobCommands(makeJob('download_failed'), false).retryDownload).toMatchObject(blocked);
    expect(previewJobCommands(makeJob('translation_failed'), false).retryTranslation).toMatchObject(blocked);
  });

  it('checks the pending Subtitle Track independently of the saved selection', () => {
    const english = makeEnglishTrack();
    const chinese = { ...english, id: 'manual:zh', languageCode: 'zh', languageName: '??', isChinese: true };
    const job = {
      ...makeJob('inspected'),
      subtitleTrack: null,
      sourceVideo: makeSourceVideo({ subtitleTracks: [english, chinese] }),
    };
    expect(previewStartDownload(job, english.id, false)).toMatchObject({ needsSettingsFix: true });
    expect(previewStartDownload(job, english.id, true)).toBeNull();
    expect(previewStartDownload(job, chinese.id, false)).toBeNull();
    expect(previewStartDownload(job, null, false)).toBeNull();
  });
});
