import type { InspectionSubmission, InspectionSubmissionOutcome } from '../../src/client/appStore/index.js';
import { describe, expect, it } from 'vitest';
import { ApiRequestError, errorNotice } from '../../src/client/api.js';
import {
  makeJob,
  makeSettings,
  makeUnconfiguredTranslationSettings,
  makeSourceVideo,
} from '../helpers/fakeAppStoreApi.js';
import { loadedStore, setup } from '../helpers/appStoreHarness.js';

const url = 'https://youtu.be/jlVid000001';

function accepted(result: InspectionSubmission): Promise<InspectionSubmissionOutcome> {
  if (result.kind !== 'accepted') throw new Error(result.kind);
  return result.promise;
}

describe('appStore Job list', () => {
  it('lists a newly created Job right away', async () => {
    const { api, store } = await loadedStore();
    const created = makeJob('job-new', 'queued_inspection', 1);
    const request = { url: makeSourceVideo().canonicalUrl };

    const creating = accepted(store.submitInspection(request.url));
    api.createJob.last().resolve(created);

    await expect(creating).resolves.toEqual({ ok: true, job: created });
    expect(api.createJob.last().args).toEqual([request]);
    expect(store.getSnapshot().jobs).toEqual([created]);
  });

  it('blocks submissions until Jobs load and rejects invalid links locally', async () => {
    const initial = setup();
    expect(initial.store.submitInspection(makeSourceVideo().canonicalUrl)).toEqual({ kind: 'not_ready' });
    expect(initial.api.createJob.calls).toHaveLength(0);
    const { store, api } = await loadedStore();
    expect(store.submitInspection(' ')).toMatchObject({
      kind: 'invalid_url',
      error: { message: '请输入 YouTube 视频链接' },
    });
    expect(api.createJob.calls).toHaveLength(0);
  });

  it.each(['queued_inspection', 'inspecting', 'inspected'] as const)(
    'reuses an existing %s Job without creating another',
    async (status) => {
      const job = makeJob('existing', status, 1);
      const { store, api } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });
      const outcome = accepted(store.submitInspection(url));
      expect(api.createJob.calls).toHaveLength(0);
      await expect(outcome).resolves.toEqual({ ok: true, job });
    },
  );

  it('prefers an active inspection over a failed inspection and a prior download of the same video', async () => {
    const active = makeJob('active', 'inspecting', 2);
    const jobs = [makeJob('failed', 'inspection_failed', 3), makeJob('download', 'completed', 1), active];
    const { store, api } = await loadedStore({ jobs: { jobs, revision: 3 } });
    const outcome = accepted(store.submitInspection(url));
    expect(api.createJob.calls).toHaveLength(0);
    await expect(outcome).resolves.toEqual({ ok: true, job: active });
  });

  it('ignores cancelled downloads when deciding whether to confirm', async () => {
    const { store, api } = await loadedStore({ jobs: { jobs: [makeJob('old', 'cancelled', 1)], revision: 1 } });
    const outcome = accepted(store.submitInspection(url));
    const job = makeJob('new', 'queued_inspection', 2);
    api.createJob.last().resolve(job);
    await expect(outcome).resolves.toEqual({ ok: true, job });
  });

  it.each(['downloading', 'completed'] as const)('requires confirmation to repeat a %s download', async (status) => {
    const job = makeJob('existing', status, 1);
    const { store, api } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });
    expect(store.submitInspection(url).kind).toBe('needs_repeat_confirmation');
    expect(api.createJob.calls).toHaveLength(0);
    const outcome = accepted(store.submitInspection(url, { confirmRepeat: true }));
    const created = makeJob('new', 'queued_inspection', 2);
    api.createJob.last().resolve(created);
    await expect(outcome).resolves.toEqual({ ok: true, job: created });
  });

  it('clears a failed retry immediately and reports creation errors to the submitter', async () => {
    const job = makeJob('failed', 'inspection_failed', 1);
    const { store, api } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });
    const retry = store.runJobCommand(job.id, 'retryInspection');
    api.retryJobInspection.last().reject(new Error('retry failed'));
    await retry;
    expect(store.getSnapshot().jobCommandErrors[job.id]?.message).toBe('retry failed');
    const outcome = accepted(store.submitInspection(url));
    expect(store.getSnapshot().jobCommandErrors).toEqual({});
    api.createJob.last().reject(new Error('creation failed'));
    await expect(outcome).resolves.toEqual({
      ok: false,
      error: { message: 'creation failed', needsSettingsFix: false },
    });
  });

  it.each(['succeeds', 'fails'])(
    'waits for cancellation and only recreates the inspection if cancellation succeeds (cancel %s)',
    async (status) => {
      const job = makeJob('active', 'inspecting', 1);
      const { store, api } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });
      const cancel = store.runJobCommand(job.id, 'cancel');
      const outcome = accepted(store.submitInspection(url));
      expect(api.createJob.calls).toHaveLength(0);
      if (status === 'fails') {
        api.cancelJob.last().reject(new Error('cancel failed'));
        await cancel;
        await expect(outcome).resolves.toMatchObject({ ok: false, error: { message: 'cancel failed' } });
        expect(api.createJob.calls).toHaveLength(0);
        return;
      }
      api.cancelJob.last().resolve(null);
      await cancel;
      const created = makeJob('replacement', 'queued_inspection', 2);
      api.createJob.last().resolve(created);
      await expect(outcome).resolves.toEqual({ ok: true, job: created });
      expect(store.getSnapshot().jobs).toEqual([created]);
    },
  );

  it('replaces a Job with a higher-revision update and ignores lower or equal revisions', async () => {
    const { jobEvents, store } = setup();
    store.start();
    const downloading = makeJob('job-1', 'downloading', 3);

    jobEvents.emit({ type: 'job_updated', job: makeJob('job-1', 'queued_download', 1) });
    jobEvents.emit({ type: 'job_updated', job: downloading });
    jobEvents.emit({ type: 'job_updated', job: makeJob('job-1', 'queued_download', 2) });
    jobEvents.emit({ type: 'job_updated', job: makeJob('job-1', 'cancelled', 3) });

    expect(store.getSnapshot().jobs).toEqual([downloading]);
  });

  it('keeps a deleted Job out of the list when late updates or stale snapshots still carry it', async () => {
    const { api, jobEvents, store } = await loadedStore({
      jobs: { jobs: [makeJob('job-1', 'completed', 2)], revision: 2 },
    });
    store.start();

    const deleting = store.deleteJob('job-1', { deleteFiles: true });
    api.deleteJob.last().resolve({ ok: true, jobId: 'job-1', deletedFiles: true });
    await deleting;
    jobEvents.emit({ type: 'job_updated', job: makeJob('job-1', 'completed', 99) });
    jobEvents.emit({ type: 'snapshot', jobs: [makeJob('job-1', 'completed', 3)], revision: 3 });

    expect(api.deleteJob.last().args).toEqual(['job-1', { deleteFiles: true }]);
    expect(store.getSnapshot().jobs).toEqual([]);
  });

  it('removes a Job when an SSE delete event arrives', async () => {
    const kept = makeJob('job-2', 'completed', 1);
    const { jobEvents, store } = await loadedStore({
      jobs: { jobs: [makeJob('job-1', 'completed', 2), kept], revision: 2 },
    });
    store.start();

    jobEvents.emit({ type: 'job_deleted', jobId: 'job-1' });

    expect(store.getSnapshot().jobs).toEqual([kept]);
  });

  it('keeps applying later updates to the other Jobs after one is deleted', async () => {
    const { jobEvents, store } = await loadedStore({
      jobs: {
        jobs: [makeJob('job-1', 'downloading', 2), makeJob('job-2', 'queued_download', 1)],
        revision: 2,
      },
    });
    store.start();
    jobEvents.emit({ type: 'job_deleted', jobId: 'job-1' });

    const keptUpdate = makeJob('job-2', 'downloading', 3);
    jobEvents.emit({ type: 'job_updated', job: keptUpdate });

    expect(store.getSnapshot().jobs).toEqual([keptUpdate]);
  });

  it('merges a stale snapshot: keeps newer local Jobs and drops Jobs the server no longer lists', async () => {
    const { jobEvents, store } = await loadedStore({
      jobs: { jobs: [makeJob('job-gone', 'completed', 2)], revision: 2 },
    });
    store.start();
    const downloading = makeJob('job-1', 'downloading', 5, '2026-01-02T00:00:00.000Z');
    const createdLater = makeJob('job-new', 'queued_inspection', 7, '2026-01-03T00:00:00.000Z');
    jobEvents.emit({ type: 'job_updated', job: downloading });
    jobEvents.emit({ type: 'job_updated', job: createdLater });

    jobEvents.emit({
      type: 'snapshot',
      jobs: [makeJob('job-1', 'queued_download', 3, '2026-01-02T00:00:00.000Z')],
      revision: 6,
    });

    expect(store.getSnapshot().jobs).toEqual([createdLater, downloading]);
  });

  it('lists Jobs newest-created first, breaking same-millisecond ties the same way whatever the arrival order', async () => {
    const oldest = makeJob('job-a', 'completed', 9, '2026-01-01T00:00:00.000Z');
    const tieX = makeJob('job-x', 'queued_download', 1, '2026-01-05T00:00:00.000Z');
    const tieY = makeJob('job-y', 'queued_download', 2, '2026-01-05T00:00:00.000Z');
    const middle = makeJob('job-b', 'completed', 2, '2026-01-02T00:00:00.000Z');

    const arrivedForward = setup();
    arrivedForward.store.start();
    for (const job of [oldest, tieX, tieY, middle]) arrivedForward.jobEvents.emit({ type: 'job_updated', job });
    const arrivedBackward = setup();
    arrivedBackward.store.start();
    for (const job of [middle, tieY, tieX, oldest]) arrivedBackward.jobEvents.emit({ type: 'job_updated', job });

    expect(arrivedForward.store.getSnapshot().jobs).toEqual([tieY, tieX, middle, oldest]);
    expect(arrivedBackward.store.getSnapshot().jobs).toEqual([tieY, tieX, middle, oldest]);
  });
});

describe('appStore Job Commands', () => {
  it.each([
    ['cancel', 'cancelJob', 'cancelled'],
    ['retryDownload', 'retryJobDownload', 'queued_download'],
    ['retryTranslation', 'retryJobTranslation', 'queued_translation'],
  ] as const)('%s publishes the Job the server returns', async (command, method, status) => {
    const { api, store } = await loadedStore({ jobs: { jobs: [makeJob('job-1', 'download_failed', 1)], revision: 1 } });
    const updated = makeJob('job-1', status, 2);

    const running = store.runJobCommand('job-1', command);
    api[method].last().resolve(updated);
    await running;

    expect(api[method].last().args).toEqual(['job-1']);
    expect(store.getSnapshot().jobs).toEqual([updated]);
  });

  it('openVideoFolder asks the server to open the folder without touching the Job', async () => {
    const job = makeJob('job-1', 'completed', 1);
    const { api, store } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });

    const running = store.runJobCommand('job-1', 'openVideoFolder');
    api.openVideoFolder.last().resolve({ ok: true, folderPath: '/downloads/job-1' });
    await running;

    expect(api.openVideoFolder.last().args).toEqual(['job-1']);
    expect(store.getSnapshot()).toMatchObject({ jobs: [job], jobCommandErrors: {} });
  });

  it('records a failed Job Command against that Job only, and clears it on re-run or dismiss', async () => {
    const { api, store } = await loadedStore();

    const failing = store.runJobCommand('job-1', 'cancel');
    api.cancelJob.last().reject(new ApiRequestError('任务已结束', { code: 'JOB_NOT_CANCELLABLE' }));
    await failing;
    const failingOther = store.runJobCommand('job-2', 'openVideoFolder');
    api.openVideoFolder.last().reject(new Error('folder missing'));
    await failingOther;

    expect(store.getSnapshot().jobCommandErrors).toEqual({
      'job-1': errorNotice(new ApiRequestError('任务已结束', { code: 'JOB_NOT_CANCELLABLE' }), ''),
      'job-2': errorNotice(new Error('folder missing'), ''),
    });

    const rerun = store.runJobCommand('job-1', 'cancel');
    expect(Object.keys(store.getSnapshot().jobCommandErrors)).toEqual(['job-2']);
    api.cancelJob.last().resolve(makeJob('job-1', 'cancelled', 2));
    await rerun;
    store.clearJobCommandError('job-2');

    expect(store.getSnapshot().jobCommandErrors).toEqual({});
  });

  it('tracks translationConfigured from loaded settings, defaulting to true before settings load', async () => {
    const initial = setup();
    expect(initial.store.getSnapshot().translationConfigured).toBe(true);

    const configured = await loadedStore({ settings: makeSettings({ translationConfigured: true }) });
    const unconfigured = await loadedStore({ settings: makeSettings({ translationConfigured: false }) });

    expect(configured.store.getSnapshot().translationConfigured).toBe(true);
    expect(unconfigured.store.getSnapshot().translationConfigured).toBe(false);
  });

  it.each(['deleteJob', 'clearCompletedJobs'])(
    'ignores late Job Command errors after %s starts, even if deletion fails',
    async (command) => {
      const job = makeJob('job-1', 'completed', 1);
      const { api, store } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });
      const opening = store.runJobCommand(job.id, 'openVideoFolder');
      const deleting =
        command === 'clearCompletedJobs' ? store.clearCompletedJobs() : store.deleteJob(job.id, { deleteFiles: false });
      api.deleteJob.last().reject(new Error('删除失败'));
      await expect(deleting).rejects.toThrow('删除失败');
      api.openVideoFolder.last().reject(new Error('folder missing'));
      await opening;
      expect(store.getSnapshot().jobCommandErrors).toEqual({});
    },
  );

  it('rejects a failed delete and keeps the Job listed', async () => {
    const job = makeJob('job-1', 'completed', 1);
    const { api, store } = await loadedStore({ jobs: { jobs: [job], revision: 1 } });

    const deleting = store.deleteJob('job-1', { deleteFiles: false });
    api.deleteJob.last().reject(new Error('删除失败'));

    await expect(deleting).rejects.toThrow('删除失败');
    expect(store.getSnapshot().jobs).toEqual([job]);
  });

  it('tracks jobsLoaded across initial load failure, initial load success, and SSE snapshot', async () => {
    const failed = setup();
    expect(failed.store.getSnapshot().jobsLoaded).toBe(false);
    const loading = failed.store.loadInitialData();
    failed.api.fetchJobs.last().reject(new Error('network down'));
    await loading;
    expect(failed.store.getSnapshot().jobsLoaded).toBe(false);
    expect(failed.store.getSnapshot().loadError).toBe('network down');

    const viaSse = setup();
    viaSse.store.start();
    expect(viaSse.store.getSnapshot().jobsLoaded).toBe(false);
    viaSse.jobEvents.emit({ type: 'snapshot', jobs: [], revision: 1 });
    expect(viaSse.store.getSnapshot().jobsLoaded).toBe(true);

    const { store } = await loadedStore();
    expect(store.getSnapshot().jobsLoaded).toBe(true);
  });

  it('clears completed Jobs sequentially without deleting files and stops on the first failure', async () => {
    const completed1 = makeJob('job-c1', 'completed', 1, '2026-01-03T00:00:00.000Z');
    const active = makeJob('job-a1', 'downloading', 1, '2026-01-02T00:00:00.000Z');
    const completed2 = makeJob('job-c2', 'completed', 1, '2026-01-01T00:00:00.000Z');
    const { api, store } = await loadedStore({
      jobs: { jobs: [completed1, active, completed2], revision: 1 },
    });

    const clearing = store.clearCompletedJobs();
    expect(api.deleteJob.last().args).toEqual(['job-c1', { deleteFiles: false }]);
    api.deleteJob.last().resolve({ ok: true, jobId: 'job-c1', deletedFiles: false });

    await expect.poll(() => api.deleteJob.calls.length).toBe(2);
    expect(api.deleteJob.last().args).toEqual(['job-c2', { deleteFiles: false }]);
    api.deleteJob.last().reject(new Error('第二条删除失败'));

    await expect(clearing).rejects.toThrow('第二条删除失败');
    expect(store.getSnapshot().jobs).toEqual([active, completed2]);
  });
});

describe('Job Command errors', () => {
  const preview = { ...makeJob('preview', 'inspected', 1), sourceVideo: makeSourceVideo() };
  const jobs = { jobs: [preview], revision: 1 };
  it('reports a missing translation key without contacting the server', async () => {
    const { store, api } = await loadedStore({ jobs, settings: makeUnconfiguredTranslationSettings() });
    await store.startDownload(preview.id, { qualityHeight: 1080, subtitleTrackId: 'manual:en' });
    expect(api.startDownload.calls).toHaveLength(0);
    expect(store.getSnapshot().jobCommandErrors[preview.id]).toMatchObject({ needsSettingsFix: true });
  });
  it('keeps the latest download error when an earlier record removal fails late', async () => {
    const { store, api } = await loadedStore({ jobs });
    const remove = store.runJobCommand(preview.id, 'deleteRecord');
    expect(api.deleteJob.last().args).toEqual([preview.id, { deleteFiles: false }]);
    const request = { qualityHeight: 1080, subtitleTrackId: null };
    const start = store.startDownload(preview.id, request);
    api.startDownload.last().reject(new Error('download failed'));
    await start;
    api.deleteJob.last().reject(new Error('late deletion'));
    await remove;
    expect(store.getSnapshot().jobCommandErrors[preview.id]?.message).toBe('download failed');
    const retry = store.startDownload(preview.id, request);
    expect(store.getSnapshot().jobCommandErrors).toEqual({});
    const queued = makeJob(preview.id, 'queued_download', 2);
    api.startDownload.last().resolve(queued);
    await retry;
    expect(store.getSnapshot().jobs).toEqual([queued]);
  });
  it('keeps a failed removal on the card until a successful retry removes the record', async () => {
    const { store, api } = await loadedStore({ jobs });
    const remove = store.runJobCommand(preview.id, 'deleteRecord');
    api.deleteJob.last().reject(new Error('cannot remove'));
    await remove;
    expect(store.getSnapshot().jobCommandErrors[preview.id]?.message).toBe('cannot remove');
    const retry = store.runJobCommand(preview.id, 'deleteRecord');
    api.deleteJob.last().resolve({ ok: true, jobId: preview.id, deletedFiles: false });
    await retry;
    expect(store.getSnapshot().jobs).toEqual([]);
    expect(store.getSnapshot().jobCommandErrors).toEqual({});
  });
  it('ignores a late download failure after changing the selection', async () => {
    const { store, api } = await loadedStore({ jobs });
    const pending = store.startDownload(preview.id, { qualityHeight: 1080, subtitleTrackId: null });
    store.clearJobCommandError(preview.id);
    api.startDownload.last().reject(new Error('old selection'));
    await expect(pending).resolves.toBeUndefined();
    expect(store.getSnapshot().jobCommandErrors).toEqual({});
  });
});
