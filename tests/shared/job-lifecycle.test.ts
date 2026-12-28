import { makeEnglishTrack, makeSourceVideo } from '../helpers/lifecycleJobs.js';
import { describe, expect, it } from 'vitest';
import {
  videoFolderDeletionFacts,
  coordinateVideoFolders,
  beginExportTransition,
  enqueueExportTransition,
  previewJobCommands,
  previewStartDownload,
  retryInspectionTransition,
  beginInspectionTransition,
  inspectionOutcomeTransition,
  cancelInspectionTransition,
  cancelTransition,
  interruptedRecoveryTransition,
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
    exportProgress: null,
    output: {
      videoFolder: '/downloads/Lifecycle Video [lcVid000001]',
      baseFileName: 'Lifecycle Video [lcVid000001]',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: null,
      bilingualSubtitlePath: null,
      exportVideoPath: null,
    },
    errorMessage: 'previous error',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision: 0,
  };
}

const sameFolder = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function sibling(status: JobStatus) {
  const job = makeJob(status);
  job.id = 'other';
  job.output.videoFolder = job.output.videoFolder.toUpperCase();
  return job;
}
describe('Job lifecycle', () => {
  it.each([
    ['completed', 'queued_export'],
    ['downloading', 'queued_translation'],
  ] as const)('preserves sibling exports from %s to %s', (from, to) => {
    const job = makeJob(from);
    const other = sibling('completed');
    other.output.exportVideoPath = 'export.mp4';
    const next = makeJob(to);
    expect(coordinateVideoFolders([job, other], job, next, sameFolder)).toEqual({
      ok: true,
      job: next,
      invalidatedJobs: [],
      foldersWithStaleExports: [],
    });
    expect(other.output.exportVideoPath).toBe('export.mp4');
  });
  it('invalidates sibling exports when retrying translation', () => {
    const job = makeJob('translation_failed');
    const other = sibling('completed');
    other.output.exportVideoPath = 'export.mp4';
    const next = makeJob('queued_translation');
    expect(coordinateVideoFolders([job, other], job, next, sameFolder)).toMatchObject({
      ok: true,
      invalidatedJobs: [{ id: 'other', output: { exportVideoPath: null } }],
      foldersWithStaleExports: [next.output],
    });
  });
  it('cleans only the new Video Folder when a queued download relocates', () => {
    const job = makeJob('queued_download');
    job.output.videoFolder = '/old';
    const old = sibling('completed');
    old.output.videoFolder = '/OLD';
    old.output.exportVideoPath = '/old/export.mp4';
    const next = makeJob('downloading');
    expect(coordinateVideoFolders([job, old], job, next, sameFolder)).toEqual({
      ok: true,
      job: next,
      invalidatedJobs: [],
      foldersWithStaleExports: [next.output],
    });
  });
  it('protects a Video Folder during deletion only while a sibling Job is active', () => {
    const job = makeJob('completed');
    const remove = (other: Job) => deleteTransition(job, videoFolderDeletionFacts([job, other], job, sameFolder));
    expect(remove(sibling('exporting'))).toMatchObject({ ok: false, code: 'VIDEO_FOLDER_IN_USE' });
    expect(remove(sibling('completed'))).toMatchObject({ ok: true });
  });
  it('invalidates sibling exports in both Video Folders on download retry without mutating Jobs', () => {
    const job = makeJob('download_failed');
    job.output.videoFolder = '/old';
    const old = sibling('completed');
    old.output.videoFolder = '/OLD';
    old.output.exportVideoPath = '/old/export.mp4';
    const other = sibling('completed');
    other.id = 'new';
    other.output.exportVideoPath = 'export.mp4';
    const next = makeJob('queued_download');
    expect(coordinateVideoFolders([job, old, other], job, next, sameFolder)).toMatchObject({
      ok: true,
      invalidatedJobs: [
        { id: 'other', output: { exportVideoPath: null } },
        { id: 'new', output: { exportVideoPath: null } },
      ],
      foldersWithStaleExports: [next.output, job.output],
    });
    expect(other.output.exportVideoPath).toBe('export.mp4');
  });
  it('fails a download in its original Video Folder when the new folder is busy', () => {
    const job = makeJob('queued_download');
    job.output.videoFolder = '/old';
    expect(
      coordinateVideoFolders([job, sibling('downloading')], job, makeJob('downloading'), sameFolder),
    ).toMatchObject({
      ok: true,
      job: { status: 'download_failed', output: { videoFolder: '/old' } },
      invalidatedJobs: [],
      foldersWithStaleExports: [],
    });
  });
  it.each(['queued_download', 'queued_translation', 'queued_export'] as const)(
    'blocks %s while another active Job uses the Video Folder',
    (status) => {
      const job = makeJob('completed');
      expect(coordinateVideoFolders([job, sibling('exporting')], job, makeJob(status), sameFolder)).toMatchObject({
        ok: false,
        code: 'JOB_IS_ACTIVE',
      });
    },
  );
  it('records unavailable export facts as a failure without starting the encoder', () => {
    const job = makeJob('queued_export');
    expect(beginExportTransition(job, { unavailable: '配置读取失败' })).toMatchObject({
      ok: true,
      job: { status: 'export_failed', errorMessage: '导出失败：配置读取失败', exportProgress: null },
    });
  });
  it('offers export for a completed Job with a Bilingual Subtitle', () => {
    const job = makeJob('completed');
    job.subtitleTrack = makeEnglishTrack();
    expect(previewJobCommands(job, false).export).toBeUndefined();
    job.output.videoFilePath = 'video.mp4';
    job.output.bilingualSubtitlePath = 'video.ass';
    expect(previewJobCommands(job, false).export).toEqual({ disabled: false });
    const facts = { sourceOnDisk: true, subtitleOnDisk: true, ffmpegAvailable: true, assFilter: true };
    expect(enqueueExportTransition(job, facts)).toMatchObject({ ok: true, job: { status: 'queued_export' } });
  });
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
  it.each(['queued_export', 'exporting'] as const)(
    'preserves completed work on cancellation or interruption of %s',
    (status) => {
      const job = makeJob(status);
      job.completedAt = '2026-01-01T00:00:00Z';
      job.output.videoFilePath = 'video.mp4';
      job.output.exportVideoPath = '/downloads/old.export.mp4';
      job.output.bilingualSubtitlePath = '/downloads/video.ass';
      job.subtitleTrack = makeEnglishTrack();
      const preserved = { completedAt: job.completedAt, output: job.output, exportProgress: null };
      expect(cancelTransition(job)).toMatchObject({ ok: true, job: { ...preserved, status: 'completed' } });
      const recovered = interruptedRecoveryTransition(job);
      expect(recovered).toMatchObject({
        ...preserved,
        status: 'export_failed',
      });
      expect(recovered?.errorMessage).toContain('导出中断');
      if (recovered)
        expect(previewJobCommands(recovered, false)).toMatchObject({
          export: { disabled: false },
          openVideoFolder: { disabled: false },
        });
    },
  );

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

describe('Job Command preview', () => {
  function makeTranslationJob(status: 'translation_failed' | 'download_failed'): Job {
    const job = makeJob(status);
    job.subtitleTrack = makeEnglishTrack();
    job.output.sourceSubtitlePath = `${job.output.videoFolder}/source/${job.output.baseFileName}.en.srt`;
    return job;
  }
  it('offers translation retry and folder access before server disk checks', () => {
    expect(previewJobCommands(makeTranslationJob('translation_failed'), true)).toEqual({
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
    expect(previewJobCommands(makeTranslationJob('download_failed'), true).retryDownload).toEqual({ disabled: false });
  });

  it('shows disabled retries with a settings notice when translation needs a key', () => {
    const blocked = { disabled: true, notice: { needsSettingsFix: true } };
    expect(previewJobCommands(makeTranslationJob('download_failed'), false).retryDownload).toMatchObject(blocked);
    expect(previewJobCommands(makeTranslationJob('translation_failed'), false).retryTranslation).toMatchObject(blocked);
  });

  it('checks the pending Subtitle Track independently of the saved selection', () => {
    const english = makeEnglishTrack();
    const chinese = { ...english, id: 'manual:zh', languageCode: 'zh', languageName: '中文', isChinese: true };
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
