import { postDownload } from '../helpers/downloadJobs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { arrayOf, isString, objectOf } from '../../src/shared/guards.js';
import { isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  extractUserMessage,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
} from '../helpers/lifecycleJobs.js';
import { createDeepSeekStubServer, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { parseJson, readJson } from '../helpers/narrow.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';

const CANCEL_WAIT_MS = 2000;
const ENGLISH_SRT = '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n';

async function postJob(harness: TestAppHarness, body: Parameters<typeof postDownload>[1]) {
  const res = await postDownload(harness, body);
  return readJson(res, isJob);
}

async function statusOf(harness: TestAppHarness, jobId: string) {
  const data = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
  return data.jobs.find((j) => j.id === jobId)?.status;
}

const isPersistedJobs = objectOf<{ jobs: Array<{ id: string; status: string }> }>({
  jobs: arrayOf(objectOf<{ id: string; status: string }>({ id: isString, status: isString })),
});

async function persistedStatusOf(harness: TestAppHarness, jobId: string) {
  const raw = await fs.readFile(path.join(harness.dataDir, 'jobs.json'), 'utf8');
  return parseJson(raw, isPersistedJobs, 'jobs.json').jobs.find((j) => j.id === jobId)?.status;
}

function translatingResponder(req: { bodyJson: unknown }) {
  const cues = extractTargetCues(req.bodyJson);
  return {
    status: 200,
    body: {
      choices: [
        {
          message: {
            role: 'assistant',
            content: JSON.stringify({
              translations: cues.map((c) => ({ index: c.index, text: `中文译文 ${c.index}` })),
            }),
          },
        },
      ],
    },
  };
}

describe('Job lifecycle: cancel races (integration)', () => {
  const { harnesses } = trackLifecycleResources();

  it('never hands a job to translation once its cancel is under way, even when download settles to queued_translation mid-cancel', async () => {
    const clock = createFakeClock();
    const deepSeek = await createDeepSeekStubServer(translatingResponder);

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, ENGLISH_SRT, 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({
      fakeYtDlp,
      hostPlatform: createFakeHostPlatform('linux', { clock }),
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-cancel-race', baseUrl: deepSeek.baseUrl } }),
    });

    const settleWritten = createDeferred<void>();
    const releaseSettleWrite = createDeferred<void>();
    let settleWriteGated = false;
    const realWriteFile = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      const [target, data] = args;
      if (
        !settleWriteGated &&
        typeof target === 'string' &&
        target.includes('jobs.json') &&
        typeof data === 'string' &&
        data.includes('"queued_translation"')
      ) {
        settleWriteGated = true;
        settleWritten.resolve();
        await releaseSettleWrite.promise;
      }
      return realWriteFile(...args);
    });

    let videoFolder = '';
    const cleanupReached = createDeferred<void>();
    const releaseCleanup = createDeferred<void>();
    const realReaddir = fs.readdir.bind(fs);
    vi.spyOn(fs, 'readdir').mockImplementation(async (...args) => {
      if (settleWriteGated && args[0] === videoFolder) {
        cleanupReached.resolve();
        await releaseCleanup.promise;
      }
      return Reflect.apply(realReaddir, fs, args);
    });

    try {
      const job = await postJob(harness, {
        video: makeSourceVideo({ videoId: 'raceCancel1', title: 'Cancel Race' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      });
      videoFolder = job.output.videoFolder;

      await settleWritten.promise;
      const cancelResPromise = fetch(`${harness.baseUrl}/api/jobs/${job.id}/cancel`, {
        method: 'POST',
      });
      await clock.waitForTimer(CANCEL_WAIT_MS);
      releaseSettleWrite.resolve();
      await cleanupReached.promise;

      const next = await postJob(harness, {
        video: makeSourceVideo({ videoId: 'raceNext002', title: 'Translate During Cancel' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      });
      await waitForCondition(async () => (await statusOf(harness, next.id)) === 'completed');
      releaseCleanup.resolve();

      const cancelRes = await cancelResPromise;
      expect(cancelRes.status).toBe(200);
      expect(await readJson(cancelRes, isJob)).toMatchObject({ id: job.id, status: 'cancelled' });

      expect(deepSeek.requests.some((req) => extractUserMessage(req.bodyJson).includes('Cancel Race'))).toBe(false);
      expect(await statusOf(harness, job.id)).toBe('cancelled');
      const entries = await fs.readdir(videoFolder);
      expect(entries.some((name) => name.endsWith('.ass'))).toBe(false);
    } finally {
      releaseSettleWrite.resolve();
      releaseCleanup.resolve();
      vi.restoreAllMocks();
      await deepSeek.close();
    }
  });

  it('keeps a job cancelled without any DeepSeek request when cancel lands after download settles to queued_translation but before the hand-off', async () => {
    const clock = createFakeClock();
    const deepSeek = await createDeepSeekStubServer(translatingResponder);

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, ENGLISH_SRT, 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({
      fakeYtDlp,
      hostPlatform: createFakeHostPlatform('linux', { clock }),
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-cancel-handoff', baseUrl: deepSeek.baseUrl } }),
    });

    const settleWritten = createDeferred<void>();
    const releaseSettleWrite = createDeferred<void>();
    let settleWriteGated = false;
    const realWriteFile = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      const [target, data] = args;
      if (
        !settleWriteGated &&
        typeof target === 'string' &&
        target.includes('jobs.json') &&
        typeof data === 'string' &&
        data.includes('"queued_translation"')
      ) {
        settleWriteGated = true;
        settleWritten.resolve();
        await releaseSettleWrite.promise;
      }
      return realWriteFile(...args);
    });

    try {
      const job = await postJob(harness, {
        video: makeSourceVideo({ videoId: 'handoffCan1', title: 'Cancel At Hand-off' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      });

      await settleWritten.promise;
      expect(await statusOf(harness, job.id)).toBe('queued_translation');

      const cancelResPromise = fetch(`${harness.baseUrl}/api/jobs/${job.id}/cancel`, {
        method: 'POST',
      });
      await clock.waitForTimer(CANCEL_WAIT_MS);
      await clock.advance(CANCEL_WAIT_MS);
      await waitForCondition(async () => (await statusOf(harness, job.id)) === 'cancelled');
      releaseSettleWrite.resolve();

      const cancelRes = await cancelResPromise;
      expect(cancelRes.status).toBe(200);
      expect(await readJson(cancelRes, isJob)).toMatchObject({ id: job.id, status: 'cancelled' });

      const next = await postJob(harness, {
        video: makeSourceVideo({ videoId: 'handoffNxt2', title: 'Translate After Hand-off' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      });
      await waitForCondition(async () => (await statusOf(harness, next.id)) === 'completed');

      expect(deepSeek.requests.length).toBeGreaterThan(0);
      expect(deepSeek.requests.some((req) => extractUserMessage(req.bodyJson).includes('Cancel At Hand-off'))).toBe(
        false,
      );
      expect(await statusOf(harness, job.id)).toBe('cancelled');
      expect(await persistedStatusOf(harness, job.id)).toBe('cancelled');
      const entries = await fs.readdir(job.output.videoFolder);
      expect(entries.some((name) => name.endsWith('.ass'))).toBe(false);
    } finally {
      releaseSettleWrite.resolve();
      vi.restoreAllMocks();
      await deepSeek.close();
    }
  });

  it('returns from cancel within the bounded wait while yt-dlp ignores the abort, and the late download result does not overwrite cancelled', async () => {
    const clock = createFakeClock();
    const slowStarted = createDeferred<void>();
    const releaseSlow = createDeferred<void>();
    const slowExited = createDeferred<void>();

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        if ((call.url ?? call.inspectionSnapshotPath)?.includes('slowExit001')) {
          slowStarted.resolve();
          try {
            await releaseSlow.promise;
            await fs.writeFile(`${outputBase}.mp4`, 'late-video-bytes', 'utf8');
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          } finally {
            slowExited.resolve();
          }
        }
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({
      fakeYtDlp,
      hostPlatform: createFakeHostPlatform('linux', { clock }),
    });
    harnesses.push(harness);

    try {
      const job = await postJob(harness, {
        video: makeSourceVideo({ videoId: 'slowExit001', title: 'Slow Exit' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      });
      await slowStarted.promise;

      const cancelResPromise = fetch(`${harness.baseUrl}/api/jobs/${job.id}/cancel`, {
        method: 'POST',
      });
      await clock.waitForTimer(CANCEL_WAIT_MS);
      await clock.advance(CANCEL_WAIT_MS);

      const cancelRes = await cancelResPromise;
      expect(cancelRes.status).toBe(200);
      expect(await readJson(cancelRes, isJob)).toMatchObject({ id: job.id, status: 'cancelled' });

      releaseSlow.resolve();
      await slowExited.promise;

      const next = await postJob(harness, {
        video: makeSourceVideo({ videoId: 'afterSlow02', title: 'After Slow Exit' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      });
      await waitForCondition(async () => (await statusOf(harness, next.id)) === 'completed');

      expect(await statusOf(harness, job.id)).toBe('cancelled');
      expect(await persistedStatusOf(harness, job.id)).toBe('cancelled');
    } finally {
      releaseSlow.resolve();
    }
  });

  async function retryWhileCancelledDownloadFinishes(videoId: string) {
    const clock = createFakeClock();
    const oldRunStarted = createDeferred<void>();
    const releaseOldRun = createDeferred<void>();
    const newRunStarted = createDeferred<void>();
    const releaseNewRun = createDeferred<void>();
    let oldRunEnded = false;
    let oldRunEndedBeforeNewRun: boolean | null = null;

    const fakeYtDlp = createFakeYtDlp({
      async download(_call, ctx) {
        if (fakeYtDlp.calls.filter((c) => c.action === 'download').length === 1) {
          oldRunStarted.resolve();
          try {
            await releaseOldRun.promise;
            return { stderr: 'ERROR: late failure from the cancelled run', exitCode: 1 };
          } finally {
            oldRunEnded = true;
          }
        }
        oldRunEndedBeforeNewRun = oldRunEnded;
        newRunStarted.resolve();
        await releaseNewRun.promise;
        return { files: { [ctx.outputPath('mp4')]: 'fresh-video' } };
      },
    });
    const harness = await createTestApp({
      fakeYtDlp,
      hostPlatform: createFakeHostPlatform('linux', { clock }),
    });
    harnesses.push(harness);

    const job = await postJob(harness, {
      video: makeSourceVideo({ videoId, title: 'Retry While Finishing' }),
      qualityHeight: 1080,
      subtitleTrack: null,
    });
    await oldRunStarted.promise;

    const cancelResPromise = fetch(`${harness.baseUrl}/api/jobs/${job.id}/cancel`, { method: 'POST' });
    await clock.waitForTimer(CANCEL_WAIT_MS);
    await clock.advance(CANCEL_WAIT_MS);
    const cancelRes = await cancelResPromise;
    expect(await readJson(cancelRes, isJob)).toMatchObject({ id: job.id, status: 'cancelled' });

    const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-download`, { method: 'POST' });

    return {
      harness,
      job,
      retryRes,
      fakeYtDlp,
      newRunStarted: newRunStarted.promise,
      oldRunEndedBeforeNewRun: () => oldRunEndedBeforeNewRun,
      endOldRun: () => releaseOldRun.resolve(),
      endNewRun: () => releaseNewRun.resolve(),
      releaseAll: () => {
        releaseOldRun.resolve();
        releaseNewRun.resolve();
      },
    };
  }

  it('requeues a Job retried while its cancelled download is still finishing, and downloads it again', async () => {
    const race = await retryWhileCancelledDownloadFinishes('retryAbrt01');
    try {
      expect(race.retryRes.status).toBe(200);
      expect(await readJson(race.retryRes, isJob)).toMatchObject({ id: race.job.id, status: 'queued_download' });

      race.endOldRun();
      race.endNewRun();
      await waitForCondition(async () => (await statusOf(race.harness, race.job.id)) === 'completed');
      const done = await race.harness.app.jobs.getJob(race.job.id);
      expect(await fs.readFile(done?.output.videoFilePath ?? '', 'utf8')).toBe('fresh-video');
      expect(race.fakeYtDlp.calls.filter((c) => c.action === 'download')).toHaveLength(2);
    } finally {
      race.releaseAll();
    }
  });

  it('starts the retried download only after the cancelled download has ended', async () => {
    const race = await retryWhileCancelledDownloadFinishes('retryAbrt02');
    try {
      expect(await statusOf(race.harness, race.job.id)).toBe('queued_download');

      race.endOldRun();
      await race.newRunStarted;
      expect(race.oldRunEndedBeforeNewRun()).toBe(true);
    } finally {
      race.releaseAll();
    }
  });

  it('drops the late yt-dlp failure of the cancelled download instead of writing it to the retried Job', async () => {
    const race = await retryWhileCancelledDownloadFinishes('retryAbrt03');
    try {
      race.endOldRun();
      await race.newRunStarted;
      await race.harness.app.jobs.flush();
      const running = await race.harness.app.jobs.getJob(race.job.id);
      expect(running?.status).toBe('downloading');
      expect(running?.errorMessage).toBeNull();
    } finally {
      race.releaseAll();
    }
  });

  it('keeps a job cancelled with no error message when yt-dlp reports a failure after the cancel', async () => {
    const downloadStarted = createDeferred<void>();
    const abortObserved = createDeferred<void>();
    const allowDownloadReturn = createDeferred<void>();
    const downloadFinished = createDeferred<void>();

    const fakeYtDlp = createFakeYtDlp({
      async download(_call, ctx) {
        downloadStarted.resolve();
        ctx.signal?.addEventListener('abort', () => abortObserved.resolve(), { once: true });
        try {
          await allowDownloadReturn.promise;
          return { exitCode: 1, stdout: '', stderr: 'ERROR: late failure after cancel' };
        } finally {
          downloadFinished.resolve();
        }
      },
    });
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);

    try {
      const job = await postJob(app, {
        video: makeSourceVideo({ videoId: 'raceCan0001', title: 'Cancel Race Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      });
      await downloadStarted.promise;

      const cancelPromise = fetch(`${app.baseUrl}/api/jobs/${job.id}/cancel`, { method: 'POST' });
      await abortObserved.promise;
      allowDownloadReturn.resolve();

      const cancelRes = await cancelPromise;
      expect(cancelRes.status).toBe(200);

      await downloadFinished.promise;
      await new Promise((resolve) => setImmediate(resolve));
      await app.app.jobs.flush();
      const latest = await app.app.jobs.getJob(job.id);
      expect(latest?.status).toBe('cancelled');
      expect(latest?.errorMessage).toBeNull();
    } finally {
      allowDownloadReturn.resolve();
    }
  });
});
