import { describe, expect, it } from 'vitest';
import { ApiRequestError, errorNotice } from '../../src/client/api.js';
import { offeredJobCommands } from '../../src/client/appStore/index.js';
import { makeJob, makeSettings } from '../helpers/fakeAppStoreApi.js';
import { loadedStore, setup } from '../helpers/appStoreHarness.js';
import { makeSourceVideo } from '../helpers/translationJobs.js';

describe('appStore Job list', () => {
  it('lists a newly created Job right away', async () => {
    const { api, store } = await loadedStore();
    const created = makeJob('job-new', 'queued_download', 1);
    const request = { video: makeSourceVideo(), qualityHeight: 1080, subtitleTrack: null };

    const creating = store.createJob(request);
    api.createJob.last().resolve(created);

    await expect(creating).resolves.toEqual(created);
    expect(api.createJob.last().args).toEqual([request]);
    expect(store.getSnapshot().jobs).toEqual([created]);
  });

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
    const createdLater = makeJob('job-new', 'queued_download', 7, '2026-01-03T00:00:00.000Z');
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

  it('offers Job Commands according to whether translation is configured', async () => {
    const job = makeJob('job-1', 'download_failed', 1);
    const configured = await loadedStore({ settings: makeSettings({ translationConfigured: true }) });
    const unconfigured = await loadedStore({ settings: makeSettings({ translationConfigured: false }) });

    expect(configured.store.offeredJobCommandsFor(job)).toEqual(offeredJobCommands(job, true));
    expect(unconfigured.store.offeredJobCommandsFor(job)).toEqual(offeredJobCommands(job, false));
  });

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

describe('appStore helpers that leave shared state alone', () => {
  it('forwards inspect, folder pick, DeepSeek test, Cookie test and extension folder calls', async () => {
    const { api, store } = await loadedStore();
    const before = store.getSnapshot();

    const picking = store.pickFolder('/downloads');
    api.pickFolder.last().resolve({ cancelled: false, path: '/picked' });
    const opening = store.openCompanionExtensionFolder();
    api.openCompanionExtensionFolder.last().resolve({ ok: true, folderPath: '/ext' });
    const inspecting = store.inspectVideo('https://youtu.be/jlVid000001');
    api.inspectVideo.last().reject(new Error('解析失败'));
    const draft = { apiKey: 'sk', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', clearApiKey: false };
    const testingDeepSeek = store.testDeepSeek(draft);
    api.testDeepSeek.last().resolve({ ok: true, message: 'ok', model: 'deepseek-flash', baseUrl: '', latencyMs: 1 });
    const testingCookies = store.testCookies({ cookieSource: { mode: 'none' } });
    api.testCookies.last().resolve({ ok: true, mode: 'none', message: 'ok', latencyMs: 1 });

    await expect(picking).resolves.toEqual({ cancelled: false, path: '/picked' });
    await expect(opening).resolves.toEqual({ ok: true, folderPath: '/ext' });
    await expect(inspecting).rejects.toThrow('解析失败');
    await expect(testingDeepSeek).resolves.toMatchObject({ ok: true });
    await expect(testingCookies).resolves.toMatchObject({ ok: true });
    expect(api.pickFolder.last().args).toEqual(['/downloads']);
    expect(api.inspectVideo.last().args).toEqual(['https://youtu.be/jlVid000001']);
    expect(api.testDeepSeek.last().args).toEqual([draft]);
    expect(store.getSnapshot()).toBe(before);
  });
});
