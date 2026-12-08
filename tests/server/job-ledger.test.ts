import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRecord } from '../../src/shared/guards.js';
import { isJob } from '../../src/shared/payloadGuards.js';
import type { JobSseEvent } from '../../src/shared/types.js';
import { isApiErrorResponse, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { readJson } from '../helpers/narrow.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import { createFakeClock, FAKE_CLOCK_START_MS } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { trackLifecycleResources, waitForCondition } from '../helpers/lifecycleJobs.js';
import { connectSse, createTestApp } from '../helpers/testEnv.js';

function failingDownloads() {
  return createFakeYtDlp({
    async download() {
      return { exitCode: 1, stdout: '', stderr: 'ERROR: network timeout' };
    },
  });
}

function changeEvents(events: JobSseEvent[]): JobSseEvent[] {
  return events.filter((event) => event.type !== 'snapshot');
}

describe('Job Ledger (HTTP + SSE)', () => {
  const { harnesses } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('emits exactly one job_updated per applied write, with increasing revisions and updatedAt from the clock', async () => {
    const clock = createFakeClock();
    const harness = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux', { clock }),
      fakeYtDlp: failingDownloads(),
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'ledger-retry',
          videoId: 'ledgerRetry',
          defaultDownloadDir,
          status: 'download_failed',
          errorMessage: '下载失败',
          revision: 5,
        }),
      ],
    });
    harnesses.push(harness);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;
      expect(sse.events[0]).toMatchObject({ type: 'snapshot', revision: 5 });

      await clock.advance(60_000);
      const res = await fetch(`${harness.baseUrl}/api/jobs/ledger-retry/retry-download`, { method: 'POST' });
      expect(res.status).toBe(200);
      await waitForCondition(async () =>
        changeEvents(sse.events).some(
          (event) => event.type === 'job_updated' && event.job.status === 'download_failed',
        ),
      );

      const updates = changeEvents(sse.events).map((event) =>
        event.type === 'job_updated' ? [event.job.status, event.job.revision, event.job.updatedAt] : [event.type],
      );
      const stamped = new Date(FAKE_CLOCK_START_MS + 60_000).toISOString();
      expect(updates).toEqual([
        ['queued_download', 6, stamped],
        ['downloading', 7, stamped],
        ['download_failed', 8, stamped],
      ]);
    } finally {
      sse.close();
    }
  });

  it('saves a write that Windows briefly locks while the clock stands still', async () => {
    const harness = await createTestApp({
      hostPlatform: createFakeHostPlatform('linux', { clock: createFakeClock() }),
      fakeYtDlp: failingDownloads(),
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({ id: 'ledger-locked', videoId: 'ledgerLock1', defaultDownloadDir, status: 'download_failed' }),
      ],
    });
    harnesses.push(harness);
    failFsCallFor('rename', path.join(harness.dataDir, 'jobs.json'), 'EBUSY', { times: 1 });

    const res = await fetch(`${harness.baseUrl}/api/jobs/ledger-locked/retry-download`, { method: 'POST' });

    expect(res.status).toBe(200);
    await waitForJob(harness.baseUrl, 'ledger-locked', (job) => job.status === 'download_failed');
  });

  it('emits nothing and keeps the revision when a command is rejected', async () => {
    const harness = await createTestApp({
      fakeYtDlp: failingDownloads(),
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({ id: 'ledger-done', videoId: 'ledgerDone1', defaultDownloadDir, revision: 3 }),
      ],
    });
    harnesses.push(harness);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;

      const cancel = await fetch(`${harness.baseUrl}/api/jobs/ledger-done/cancel`, { method: 'POST' });
      expect(cancel.status).toBe(409);
      const retry = await fetch(`${harness.baseUrl}/api/jobs/ledger-done/retry-translation`, {
        method: 'POST',
      });
      expect(retry.status).toBe(400);
      expect(await readJson(retry, isApiErrorResponse)).toMatchObject({ code: 'TRANSLATION_NOT_APPLICABLE' });

      const listed = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      expect(listed.revision).toBe(3);
      expect(listed.jobs[0]?.revision).toBe(3);

      const del = await fetch(`${harness.baseUrl}/api/jobs/ledger-done`, { method: 'DELETE' });
      expect(del.status).toBe(200);
      await waitForCondition(async () => changeEvents(sse.events).length > 0);
      expect(changeEvents(sse.events)).toEqual([{ type: 'job_deleted', jobId: 'ledger-done' }]);
    } finally {
      sse.close();
    }
  });

  it('emits job_deleted on delete and continues revisions after it', async () => {
    const harness = await createTestApp({
      fakeYtDlp: failingDownloads(),
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({ id: 'ledger-delete', videoId: 'ledgerDel01', defaultDownloadDir, revision: 2 }),
      ],
    });
    harnesses.push(harness);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;

      const res = await fetch(`${harness.baseUrl}/api/jobs/ledger-delete`, { method: 'DELETE' });
      expect(res.status).toBe(200);
      await waitForCondition(async () => changeEvents(sse.events).length > 0);
      expect(changeEvents(sse.events)).toEqual([{ type: 'job_deleted', jobId: 'ledger-delete' }]);

      const reconnected = connectSse(`${harness.baseUrl}/api/events`);
      try {
        await reconnected.ready;
        expect(reconnected.events[0]).toEqual({ type: 'snapshot', jobs: [], revision: 3 });
      } finally {
        reconnected.close();
      }
    } finally {
      sse.close();
    }
  });
});

describe('Job Ledger (rejected deletes)', () => {
  const { harnesses } = trackLifecycleResources();

  it('rejects deleting an active Job without emitting anything, then emits only the cancel', async () => {
    const fakeYtDlp = createFakeYtDlp({
      async download(_call, ctx) {
        await ctx.waitForAbort();
        return { exitCode: 1, stdout: '', stderr: 'ERROR: aborted' };
      },
    });
    const harness = await createTestApp({
      fakeYtDlp,
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'ledger-active',
          videoId: 'ledgerAct01',
          defaultDownloadDir,
          status: 'download_failed',
          errorMessage: '下载失败',
          revision: 4,
        }),
      ],
    });
    harnesses.push(harness);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;
      const statuses = () =>
        changeEvents(sse.events).map((event) =>
          event.type === 'job_updated' ? [event.type, event.job.status, event.job.revision] : [event.type],
        );

      const retry = await fetch(`${harness.baseUrl}/api/jobs/ledger-active/retry-download`, { method: 'POST' });
      expect(retry.status).toBe(200);
      await waitForCondition(() => fakeYtDlp.calls.some((call) => call.action === 'download'));
      await waitForCondition(() => statuses().length >= 2);
      const beforeDelete = statuses();
      expect(beforeDelete).toEqual([
        ['job_updated', 'queued_download', 5],
        ['job_updated', 'downloading', 6],
      ]);

      const del = await fetch(`${harness.baseUrl}/api/jobs/ledger-active`, { method: 'DELETE' });
      expect(del.status).toBe(409);
      expect(await readJson(del, isApiErrorResponse)).toMatchObject({ code: 'JOB_IS_ACTIVE' });

      const listed = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      expect(listed.revision).toBe(6);
      expect(listed.jobs).toMatchObject([{ id: 'ledger-active', status: 'downloading', revision: 6 }]);
      expect(statuses()).toEqual(beforeDelete);

      const cancel = await fetch(`${harness.baseUrl}/api/jobs/ledger-active/cancel`, { method: 'POST' });
      expect(cancel.status).toBe(200);
      await waitForCondition(() => statuses().length > beforeDelete.length);
      await waitForJob(harness.baseUrl, 'ledger-active', (job) => job.status === 'cancelled');
      expect(statuses().slice(beforeDelete.length)).toEqual([['job_updated', 'cancelled', 7]]);
    } finally {
      sse.close();
    }
  });
});

describe('Job Ledger (persisted file)', () => {
  const { harnesses } = trackLifecycleResources();

  async function readPersistedJobs(dataDir: string): Promise<unknown[]> {
    const persisted: unknown = JSON.parse(await fs.readFile(path.join(dataDir, 'jobs.json'), 'utf8'));
    const jobs: unknown[] = isRecord(persisted) && Array.isArray(persisted.jobs) ? persisted.jobs : [];
    return jobs;
  }

  it('skips unreadable entries on load but keeps them in jobs.json across saves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = { id: 'ledger-broken', status: 'mystery' };
    const harness = await createTestApp({
      fakeYtDlp: failingDownloads(),
      jobsFile: ({ defaultDownloadDir }) => {
        const seeded = makeSeedJob({
          id: 'ledger-legacy',
          videoId: 'ledgerLeg01',
          defaultDownloadDir,
          status: 'downloading',
        });
        const legacy = Object.fromEntries(Object.entries(seeded).filter(([key]) => key !== 'revision'));
        return { version: 1, revision: 2, jobs: [legacy, broken, 'not a job'] };
      },
    });
    harnesses.push(harness);

    const listed = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);

    expect(listed.jobs.map((job) => [job.id, job.status, job.revision])).toEqual([
      ['ledger-legacy', 'download_failed', 3],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    const recovered = await readPersistedJobs(harness.dataDir);
    expect(recovered.filter(isJob).map((job) => [job.id, job.status])).toEqual([['ledger-legacy', 'download_failed']]);
    expect(recovered.slice(1)).toEqual([broken, 'not a job']);

    const del = await fetch(`${harness.baseUrl}/api/jobs/ledger-legacy`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    await harness.restart();

    const afterDelete = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(afterDelete.jobs).toEqual([]);
    expect(await readPersistedJobs(harness.dataDir)).toEqual([broken, 'not a job']);
  });

  it('reads translation progress saved before it carried a phase as the translating phase', async () => {
    const harness = await createTestApp({
      fakeYtDlp: failingDownloads(),
      jobsFile: ({ defaultDownloadDir }) => {
        const seeded = makeSeedJob({
          id: 'ledger-old-progress',
          videoId: 'ledgerOld01',
          defaultDownloadDir,
          status: 'translation_failed',
        });
        const saved = { ...seeded, translationProgress: { completedCues: 4, totalCues: 9 } };
        return { version: 1, revision: seeded.revision, jobs: [saved] };
      },
    });
    harnesses.push(harness);

    const listed = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);

    expect(listed.jobs.map((job) => job.translationProgress)).toEqual([
      { phase: 'translating', completedCues: 4, totalCues: 9 },
    ]);
  });

  it('keeps a saved orientation and reads Jobs saved before they carried one as landscape', async () => {
    const harness = await createTestApp({
      fakeYtDlp: failingDownloads(),
      jobsFile: ({ defaultDownloadDir }) => {
        const portrait = makeSeedJob({
          id: 'ledger-portrait',
          videoId: 'ledgerTall1',
          defaultDownloadDir,
          orientation: 'portrait',
        });
        const older = Object.fromEntries(
          Object.entries(
            makeSeedJob({ id: 'ledger-no-orientation', videoId: 'ledgerOld02', defaultDownloadDir }),
          ).filter(([key]) => key !== 'orientation'),
        );
        return { version: 1, revision: 0, jobs: [portrait, older] };
      },
    });
    harnesses.push(harness);

    const listed = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);

    expect(listed.jobs.map((job) => [job.id, job.orientation])).toEqual([
      ['ledger-portrait', 'portrait'],
      ['ledger-no-orientation', 'landscape'],
    ]);
  });
});
