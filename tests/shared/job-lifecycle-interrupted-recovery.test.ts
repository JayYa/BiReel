import { describe, expect, it } from 'vitest';
import { interruptedRecoveryTransition } from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';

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
    subtitleTrack: null,
    status,
    downloadProgress: {
      percent: 0,
      speedText: null,
      totalSizeText: null,
      downloadedText: null,
      etaText: null,
    },
    translationProgress: null,
    output: {
      videoFolder: '/downloads/Lifecycle Video [lcVid000001]',
      baseFileName: 'Lifecycle Video [lcVid000001]',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: null,
      bilingualSubtitlePath: null,
    },
    errorMessage: 'earlier message',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 7,
  };
}

const DOWNLOAD_INTERRUPTED = '服务重启导致下载中断，可重试下载';
const TRANSLATION_INTERRUPTED = '服务重启导致翻译中断，可仅重试翻译';

describe('Job lifecycle: recovering Jobs interrupted by a restart', () => {
  it.each<[JobStatus, JobStatus, string]>([
    ['queued_inspection', 'inspection_failed', '服务重启导致解析中断，可重试解析'],
    ['inspecting', 'inspection_failed', '服务重启导致解析中断，可重试解析'],
    ['queued_download', 'download_failed', DOWNLOAD_INTERRUPTED],
    ['downloading', 'download_failed', DOWNLOAD_INTERRUPTED],
    ['queued_translation', 'translation_failed', TRANSLATION_INTERRUPTED],
    ['translating', 'translation_failed', TRANSLATION_INTERRUPTED],
  ])('an interrupted %s Job becomes %s', (status, recoveredStatus, message) => {
    const job = makeJob(status);
    expect(interruptedRecoveryTransition(job)).toEqual({
      ...job,
      status: recoveredStatus,
      errorMessage: message,
    });
  });

  it('keeps inspected jobs ready', () => expect(interruptedRecoveryTransition(makeJob('inspected'))).toBeNull());
  it('a translation_failed Job needs no recovery', () => {
    expect(interruptedRecoveryTransition(makeJob('translation_failed'))).toBeNull();
  });
});
