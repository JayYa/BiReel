import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import fs from 'node:fs/promises';
import { makeSourceVideo } from '../helpers/lifecycleJobs.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { holdFsCallFor } from '../helpers/fsFailure.js';
import { expect, it, vi } from 'vitest';
import { isApiErrorResponse, isDeleteJobResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { required, readJson } from '../helpers/narrow.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createDeepSeekStubServer, createTestApp, connectSse } from '../helpers/testEnv.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { createDeferred, waitForCondition } from '../helpers/translationJobs.js';

const url = 'https://youtu.be/snapVid0001?list=abc';
function metadata(id = 'snapVid0001') {
  return {
    json: {
      id,
      title: 'Demo',
      channel: 'Lab',
      duration: 60,
      formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, width: 720 }],
      subtitles: { en: [{ ext: 'vtt', url: 'https://example.test/en.vtt' }] },
    },
  };
}
function post(base: string, body: unknown, path = '') {
  return fetch(base + '/api/jobs' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

it('rejects invalid URLs and streams a persisted Job before inspection finishes', async () => {
  const gate = createDeferred<void>();
  const app = await createTestApp({
    fakeYtDlp: createFakeYtDlp({
      async inspect() {
        await gate.promise;
        return metadata();
      },
    }),
  });
  const base = app.baseUrl;
  const sse = connectSse(base + '/api/events');
  try {
    await sse.ready;
    const bad = await post(base, { url: 'bad' });
    expect(bad.status).toBe(400);
    expect(await readJson(bad, isApiErrorResponse)).toMatchObject({ code: 'INVALID_VIDEO_URL' });
    expect(await readJson(await fetch(base + '/api/jobs'), isJobsListResponse)).toEqual({ jobs: [], revision: 0 });
    const res = await post(base, { url });
    expect(res.status).toBe(201);
    const job = await readJson(res, isJob);
    expect(job).toMatchObject({ status: 'queued_inspection', videoId: 'snapVid0001' });
    await waitForJob(base, job.id, (j) => j.status === 'inspecting');
    gate.resolve();
    const ready = await waitForJob(base, job.id, (j) => j.status === 'inspected');
    expect(ready).toMatchObject({
      title: 'Demo',
      channel: 'Lab',
      durationSeconds: 60,
      sourceVideo: { strippedPlaylist: true, defaultQualityHeight: 1080, subtitleTracks: [{ languageCode: 'en' }] },
    });
    await waitForCondition(async () =>
      sse.events.some((e) => e.type === 'job_updated' && e.job.status === 'inspected'),
    );
    expect(sse.events.flatMap((e) => (e.type === 'job_updated' ? [[e.job.status, e.job.revision]] : []))).toEqual([
      ['queued_inspection', 1],
      ['inspecting', 2],
      ['inspected', 3],
    ]);
  } finally {
    gate.resolve();
    sse.close();
    await app.cleanup();
  }
});

it('runs three inspections, starts a fourth when a slot opens and lets download and translation run independently', async () => {
  const gate = createDeferred<void>();
  const first = createDeferred<void>();
  const started: string[] = [];
  const fakeYtDlp = createFakeYtDlp({
    async inspect(call) {
      const id = new URL(call.url ?? '').searchParams.get('v') ?? '';
      started.push(id);
      await (id === 'snapVid0001' ? first : gate).promise;
      return metadata(id);
    },
    download: (_, ctx) => ({
      files: {
        [ctx.outputPath('mp4')]: 'video',
        [ctx.outputPath('en.srt')]: '1\n00:00:01,000 --> 00:00:03,000\nHello\n',
      },
    }),
  });
  const app = await createTestApp({ fakeYtDlp });
  const base = app.baseUrl;
  const stub = await createDeepSeekStubServer(() => ({ status: 401, body: { error: { message: 'Invalid key' } } }));
  try {
    await fetch(base + '/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-test', baseUrl: stub.baseUrl } }),
    });
    const jobs = [];
    for (const n of [1, 2, 3, 4])
      jobs.push(await readJson(await post(base, { url: 'https://youtu.be/snapVid000' + n }), isJob));
    await waitForCondition(async () => started.length >= 3);
    expect(started).toHaveLength(3);
    const list = await readJson(await fetch(base + '/api/jobs'), isJobsListResponse);
    expect(list.jobs.map((j) => j.status)).toEqual(['queued_inspection', 'inspecting', 'inspecting', 'inspecting']);
    expect(await readJson(await post(base, { url: 'https://youtu.be/snapVid0004' }), isJob)).toEqual(list.jobs[0]);
    first.resolve();
    await waitForCondition(async () => started.length === 4);
    const ready = await waitForJob(base, required(jobs[0]).id, (j) => j.status === 'inspected');
    const download = await readJson(
      await post(
        base,
        { qualityHeight: 1080, subtitleTrackId: required(ready.sourceVideo?.subtitleTracks[0]).id },
        '/' + ready.id + '/start-download',
      ),
      isJob,
    );
    expect(download.subtitleTrack).toEqual(ready.sourceVideo?.subtitleTracks[0]);
    await waitForJob(base, download.id, (j) => j.status === 'translation_failed');
    expect(stub.requests.length).toBeGreaterThan(0);
  } finally {
    first.resolve();
    gate.resolve();
    await app.cleanup();
    await stub.close();
  }
});

it('validates persisted options and settings, then starts the same Job using its Inspection Snapshot', async () => {
  const fakeYtDlp = createFakeYtDlp({
    inspect: () => metadata(),
    download: (_, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'video' } }),
  });
  const app = await createTestApp({ fakeYtDlp });
  const base = app.baseUrl;
  try {
    const job = await readJson(await post(base, { url }), isJob);
    const ready = await waitForJob(base, job.id, (j) => j.status === 'inspected');
    const start = (qualityHeight: number, subtitleTrackId: string | null) =>
      post(base, { qualityHeight, subtitleTrackId }, '/' + job.id + '/start-download');
    expect((await start(480, null)).status).toBe(400);
    expect((await start(1080, 'bogus')).status).toBe(400);
    expect(
      await readJson(await start(1080, required(ready.sourceVideo?.subtitleTracks[0]).id), isApiErrorResponse),
    ).toMatchObject({
      code: 'MISSING_DEEPSEEK_API_KEY',
    });
    const res = await start(1080, null);
    expect(res.status).toBe(200);
    expect(await readJson(res, isJob)).toMatchObject({
      id: job.id,
      createdAt: job.createdAt,
      status: 'queued_download',
      orientation: 'portrait',
      qualityHeight: 1080,
      subtitleTrack: null,
    });
    const repeated = await start(1080, null);
    expect(repeated.status).toBe(409);
    expect(await readJson(repeated, isApiErrorResponse)).toMatchObject({ error: '请在解析完成后开始下载。' });
    await waitForJob(base, job.id, (j) => j.status === 'completed');
    expect(fakeYtDlp.calls.find((c) => c.action === 'download')?.inspectionSnapshotPath).toEqual(expect.any(String));
  } finally {
    await app.cleanup();
  }
});

it('recovers interrupted inspections and deletes inspection records without removing an existing Video Folder', async () => {
  const sourceVideo = makeSourceVideo();
  const app = await createTestApp({
    jobs: ({ defaultDownloadDir }) =>
      (['queued_inspection', 'inspecting', 'inspected'] as const).map((status, i) =>
        makeSeedJob({
          id: status,
          videoId: sourceVideo.videoId,
          title: sourceVideo.title,
          status,
          defaultDownloadDir,
          revision: i + 1,
          ...(status === 'inspected' ? { sourceVideo } : {}),
        }),
      ),
  });
  try {
    const list = await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse);
    expect(list.jobs).toMatchObject([
      { status: 'inspection_failed', revision: 4 },
      { status: 'inspection_failed', revision: 5 },
      { status: 'inspected', revision: 3, sourceVideo },
    ]);
    expect(list.jobs[0]?.errorMessage).toContain('重试解析');
    const folder = required(list.jobs[0]).output.videoFolder;
    await fs.mkdir(folder, { recursive: true });
    for (const job of list.jobs) {
      const res = await fetch(app.baseUrl + '/api/jobs/' + job.id + '?deleteFiles=true', { method: 'DELETE' });
      expect(await readJson(res, isDeleteJobResponse)).toMatchObject({ ok: true, deletedFiles: false });
      expect((await fs.stat(folder)).isDirectory()).toBe(true);
    }
  } finally {
    await app.cleanup();
  }
});

it('rejects a stale start when another selection wins during Download Root validation', async () => {
  const app = await createTestApp({
    fakeYtDlp: createFakeYtDlp({
      inspect: () => metadata(),
      download: (_, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'video' } }),
    }),
  });
  try {
    const job = await readJson(await post(app.baseUrl, { url }), isJob);
    await waitForJob(app.baseUrl, job.id, (j) => j.status === 'inspected');
    await fs.mkdir(app.defaultDownloadDir, { recursive: true });
    const held = holdFsCallFor('stat', app.defaultDownloadDir);
    const start = () =>
      post(app.baseUrl, { qualityHeight: 1080, subtitleTrackId: null }, '/' + job.id + '/start-download');
    const stale = start();
    try {
      await held.reached;
      expect((await start()).status).toBe(200);
    } finally {
      held.release();
    }
    const res = await stale;
    expect(res.status).toBe(409);
    expect(await readJson(res, isApiErrorResponse)).toMatchObject({ code: 'JOB_CHANGED' });
    await waitForJob(app.baseUrl, job.id, (j) => j.status === 'completed');
    expect(app.fakeYtDlp?.calls.filter((c) => c.action === 'download')).toHaveLength(1);
  } finally {
    vi.restoreAllMocks();
    await app.cleanup();
  }
});

it('keeps structured inspection failures after restart', async () => {
  const app = await createTestApp({
    fakeYtDlp: createFakeYtDlp({
      inspect: () => ({ exitCode: 1, stderr: 'ERROR: Sign in to confirm you’re not a bot' }),
    }),
  });
  try {
    const job = await readJson(await post(app.baseUrl, { url }), isJob);
    const failed = await waitForJob(app.baseUrl, job.id, (j) => j.status === 'inspection_failed');
    expect(failed.inspectionFailure?.kind).toBe('login_required');
    await app.restart();
    expect((await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse)).jobs).toEqual([failed]);
  } finally {
    await app.cleanup();
  }
});

it('queues a replacement Job while its cancelled inspection still occupies the third slot', async () => {
  const aborted = createDeferred<void>();
  const gate = createDeferred<void>();
  const started: string[] = [];
  const app = await createTestApp({
    hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
    fakeYtDlp: createFakeYtDlp({
      async inspect(call, ctx) {
        const id = new URL(call.url ?? '').searchParams.get('v') ?? '';
        started.push(id);
        ctx.signal.addEventListener('abort', () => aborted.resolve());
        await gate.promise;
        return metadata(id);
      },
    }),
  });
  try {
    const submit = async (n: number) =>
      readJson(await post(app.baseUrl, { url: 'https://youtu.be/snapVid000' + n }), isJob);
    const original = await submit(1);
    await submit(2);
    await submit(3);
    await waitForCondition(async () => started.length === 3);
    const cancellation = post(app.baseUrl, {}, '/' + original.id + '/cancel');
    await aborted.promise;
    const replacement = await submit(1);
    expect(replacement.id).not.toBe(original.id);
    expect(replacement.status).toBe('queued_inspection');
    expect(started).toHaveLength(3);
    gate.resolve();
    expect((await cancellation).status).toBe(204);
    const repeat = await post(app.baseUrl, {}, '/' + original.id + '/cancel');
    expect(repeat.status).toBe(404);
    expect(await readJson(repeat, isApiErrorResponse)).toMatchObject({ code: 'JOB_NOT_FOUND' });
    await waitForJob(app.baseUrl, replacement.id, (j) => j.status === 'inspected');
  } finally {
    gate.resolve();
    await app.cleanup();
  }
});

it('aborts the inspection process and emits one deletion even when two cancels race a late result', async () => {
  const started = createDeferred<AbortSignal>();
  const gate = createDeferred<void>();
  const app = await createTestApp({
    fakeYtDlp: createFakeYtDlp({
      async inspect(_, ctx) {
        started.resolve(ctx.signal);
        await gate.promise;
        return metadata();
      },
    }),
  });
  const base = app.baseUrl;
  const sse = connectSse(base + '/api/events');
  try {
    await sse.ready;
    const job = await readJson(await post(base, { url }), isJob);
    const signal = await started.promise;
    const cancel = () => post(base, {}, '/' + job.id + '/cancel');
    const pending = Promise.all([cancel(), cancel()]);
    await waitForCondition(async () => signal.aborted);
    const during = await readJson(await fetch(base + '/api/jobs'), isJobsListResponse);
    expect(during.jobs).toMatchObject([{ id: job.id, status: 'inspecting' }]);
    gate.resolve();
    const responses = await pending;
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([204, 404]);
    expect(signal.aborted).toBe(true);
    await waitForCondition(async () => sse.events.some((e) => e.type === 'job_deleted'));
    expect(sse.events.filter((e) => e.type === 'job_deleted')).toEqual([{ type: 'job_deleted', jobId: job.id }]);
    expect(sse.events.flatMap((e) => (e.type === 'job_updated' ? [e.job.status] : []))).toEqual([
      'queued_inspection',
      'inspecting',
    ]);
    expect(await readJson(await fetch(base + '/api/jobs'), isJobsListResponse)).toEqual({ jobs: [], revision: 3 });
  } finally {
    gate.resolve();
    sse.close();
    await app.cleanup();
  }
});

it('retries an interrupted inspection and a subsequent login failure in place, rejecting stale actions', async () => {
  const fakeYtDlp = createFakeYtDlp({
    inspect: () => ({ exitCode: 1, stderr: 'ERROR: Sign in to confirm you’re not a bot' }),
  });
  const app = await createTestApp({
    fakeYtDlp,
    jobs: ({ defaultDownloadDir }) => [
      makeSeedJob({ id: 'restart', videoId: 'snapVid0001', defaultDownloadDir, status: 'inspecting' }),
    ],
  });
  const retry = () => post(app.baseUrl, {}, '/restart/retry-inspection');
  try {
    const first = await readJson(await retry(), isJob);
    expect(first).toMatchObject({ id: 'restart', status: 'queued_inspection', errorMessage: null });
    const failed = await waitForJob(app.baseUrl, first.id, (j) => j.status === 'inspection_failed');
    expect(failed.inspectionFailure?.kind).toBe('login_required');
    fakeYtDlp.on('inspect', () => metadata());
    const second = await readJson(await post(app.baseUrl, { url }), isJob);
    expect(second).toMatchObject({
      id: 'restart',
      status: 'queued_inspection',
      createdAt: first.createdAt,
      errorMessage: null,
    });
    expect(second.originalUrl).toBe(url);
    expect(second.inspectionFailure).toBeUndefined();
    await waitForJob(app.baseUrl, first.id, (j) => j.status === 'inspected');
    expect((await retry()).status).toBe(409);
    expect((await post(app.baseUrl, {}, '/restart/cancel')).status).toBe(409);
    expect(fakeYtDlp.calls.filter((c) => c.action === 'inspect')).toHaveLength(2);
  } finally {
    await app.cleanup();
  }
});

it('coalesces simultaneous URL variants during inspection and preserves the ready preview', async () => {
  const gate = createDeferred<void>();
  const fakeYtDlp = createFakeYtDlp({
    async inspect() {
      await gate.promise;
      return metadata();
    },
  });
  const app = await createTestApp({ fakeYtDlp });
  const submit = async (link: string) => readJson(await post(app.baseUrl, { url: link }), isJob);
  try {
    const jobs = await Promise.all([url, 'https://www.youtube.com/watch?v=snapVid0001', url].map(submit));
    const id = required(jobs[0]).id;
    expect(jobs.map((job) => job.id)).toEqual([id, id, id]);
    await waitForJob(app.baseUrl, id, (j) => j.status === 'inspecting');
    expect(await submit(url)).toMatchObject({ id, status: 'inspecting' });
    gate.resolve();
    const ready = await waitForJob(app.baseUrl, id, (j) => j.status === 'inspected');
    expect(await submit(url)).toEqual(ready);
    expect(fakeYtDlp.calls.filter((c) => c.action === 'inspect')).toHaveLength(1);
  } finally {
    gate.resolve();
    await app.cleanup();
  }
});
