import { describe, expect, it } from 'vitest';
import { openVideoFolderTransition } from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';
import { ALL_JOB_STATUSES } from '../helpers/jobStatuses.js';

function makeJob(status: JobStatus, videoFolder: string): Job {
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
      videoFolder,
      baseFileName: 'Lifecycle Video [lcVid000001]',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: null,
      bilingualSubtitlePath: null,
    },
    errorMessage: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
  };
}


const FOLDER = '/downloads/Lifecycle Video [lcVid000001]';

describe('Job lifecycle: opening the Video Folder', () => {
  it.each(ALL_JOB_STATUSES)('a %s Job with a Video Folder can open it', (status) => {
    const job = makeJob(status, FOLDER);
    expect(openVideoFolderTransition(job, { videoFolderOnDisk: true })).toEqual({ ok: true, job });
  });

  it.each(ALL_JOB_STATUSES)('a %s Job without a Video Folder cannot open one', (status) => {
    const job = makeJob(status, '');
    expect(openVideoFolderTransition(job, { videoFolderOnDisk: false })).toEqual({
      ok: false,
      code: 'VIDEO_FOLDER_NOT_FOUND',
      message: '该任务尚未生成本地文件夹。',
    });
  });

  it.each(ALL_JOB_STATUSES)('a %s Job whose Video Folder is gone from disk cannot open it', (status) => {
    expect(openVideoFolderTransition(makeJob(status, FOLDER), { videoFolderOnDisk: false })).toEqual({
      ok: false,
      code: 'VIDEO_FOLDER_NOT_FOUND',
      message: '对应的本地文件夹不存在或已被移除（/downloads/Lifecycle Video [lcVid000001]）。',
    });
  });
});
