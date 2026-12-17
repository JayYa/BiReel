import { describe, expect, it } from 'vitest';
import {
  retryInspectionTransition,
  beginInspectionTransition,
  inspectionOutcomeTransition,
  cancelInspectionTransition,
  cancelTransition,
  deleteTransition,
  isActiveJob,
} from '../../src/shared/jobLifecycle.js';
import type { Job, JobStatus } from '../../src/shared/types.js';
import { ACTIVE_JOB_STATUSES, FINISHED_JOB_STATUSES } from '../helpers/jobStatuses.js';

const FOLDER_FREE = { videoFolderInUse: false };
const FOLDER_IN_USE = { videoFolderInUse: true };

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
      percent: 42,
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
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
  };
}

describe('Job lifecycle', () => {
  it.each(ACTIVE_JOB_STATUSES)('a %s Job is active', (status) => {
    expect(isActiveJob(makeJob(status))).toBe(true);
  });

  it.each(FINISHED_JOB_STATUSES)('a %s Job is not active', (status) => {
    expect(isActiveJob(makeJob(status))).toBe(false);
  });

  it.each(['queued_inspection', 'inspecting'] as const)('does not turn %s into a cancelled download', (status) => {
    expect(cancelInspectionTransition(makeJob(status))).toEqual({ ok: true, job: makeJob(status) });
    expect(cancelInspectionTransition(makeJob('inspected')).ok).toBe(false);
    expect(cancelTransition(makeJob(status))).toMatchObject({ ok: false, code: 'JOB_NOT_CANCELLABLE' });
  });
  it('requeues only failed inspections and clears the earlier failure', () => {
    const job = makeJob('inspection_failed');
    expect(retryInspectionTransition(job)).toEqual({
      ok: true,
      job: { ...job, status: 'queued_inspection', errorMessage: null },
    });
    expect(retryInspectionTransition(makeJob('inspected'))).toMatchObject({
      ok: false,
      code: 'JOB_RETRY_INSPECTION_NOT_ALLOWED',
    });
  });
  it('only accepts inspection work and outcomes in their respective states', () => {
    const queued = makeJob('queued_inspection');
    const running = makeJob('inspecting');
    expect(beginInspectionTransition(queued)).toMatchObject({ ok: true, job: running });
    expect(beginInspectionTransition(running)).toMatchObject({ ok: false, code: 'JOB_NOT_QUEUED_FOR_INSPECTION' });
    expect(inspectionOutcomeTransition(queued, { errorMessage: 'failed', failure: undefined })).toMatchObject({
      ok: false,
      code: 'JOB_NOT_INSPECTING',
    });
    expect(inspectionOutcomeTransition(running, { errorMessage: 'failed', failure: undefined })).toMatchObject({
      ok: true,
      job: { status: 'inspection_failed', errorMessage: 'failed' },
    });
  });
  it('cancelling a downloading Job yields a cancelled Job with the error cleared', () => {
    expect(cancelTransition(makeJob('downloading'))).toEqual({
      ok: true,
      job: { ...makeJob('downloading'), status: 'cancelled', errorMessage: null },
    });
  });

  it('cancelling a completed Job is refused as already finished', () => {
    expect(cancelTransition(makeJob('completed'))).toEqual({
      ok: false,
      code: 'JOB_NOT_CANCELLABLE',
      message: '当前任务已结束，无法取消。',
    });
  });

  it('deleting a download_failed Job is allowed and leaves the Job unchanged', () => {
    expect(deleteTransition(makeJob('download_failed'), FOLDER_FREE)).toEqual({
      ok: true,
      job: makeJob('download_failed'),
    });
  });

  it('deleting a cancelled Job is refused while its Video Folder is used by another active Job', () => {
    expect(deleteTransition(makeJob('cancelled'), FOLDER_IN_USE)).toEqual({
      ok: false,
      code: 'VIDEO_FOLDER_IN_USE',
      message: '该本地文件夹正被另一个进行中的任务使用，请先取消该任务后再删除文件夹。',
    });
  });

  it('deleting a translating Job is refused as active before the Video Folder is considered', () => {
    expect(deleteTransition(makeJob('translating'), FOLDER_IN_USE)).toMatchObject({ ok: false, code: 'JOB_IS_ACTIVE' });
  });

  it('deleting a queued_download Job is refused until it is cancelled', () => {
    expect(deleteTransition(makeJob('queued_download'), FOLDER_FREE)).toEqual({
      ok: false,
      code: 'JOB_IS_ACTIVE',
      message: '进行中的任务无法直接删除，请先点击「取消」中止任务后再删除。',
    });
  });
});
