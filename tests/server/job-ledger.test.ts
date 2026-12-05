import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobLedger } from '../../src/server/jobLedger.js';
import { isRecord } from '../../src/shared/guards.js';
import { isJob } from '../../src/shared/payloadGuards.js';
import { cancelTransition, deleteTransition, retryDownloadTransition } from '../../src/shared/jobLifecycle.js';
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

describe('Job Ledger (direct)', () => {
  const { harnesses } = trackLifecycleResources();

  it('rejects a removal when the Job became active after the delete check', async () => {
    const harness = await createTestApp({
      fakeYtDlp: failingDownloads(),
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'ledger-race',
          videoId: 'ledgerRace1',
          defaultDownloadDir,
          status: 'download_failed',
          errorMessage: '下载失败',
          revision: 4,
        }),
      ],
    });
    harnesses.push(harness);
    const ledger = harness.app.jobLedger;
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;

      const retried = await ledger.transition('ledger-race', (current) =>
        retryDownloadTransition(
          current,
          { translationConfigured: true, downloadDir: { ok: true, path: harness.defaultDownloadDir } },
          () => current.output,
        ),
      );
      expect(retried).toMatchObject({ kind: 'applied', job: { status: 'queued_download' } });

      const removed = await ledger.remove('ledger-race', (current) =>
        deleteTransition(current, { videoFolderInUse: false }),
      );
      expect(removed).toMatchObject({ kind: 'rejected', rejection: { ok: false, code: 'JOB_IS_ACTIVE' } });

      expect(await ledger.getById('ledger-race')).toMatchObject({ status: 'queued_download', revision: 5 });

      const fence = await ledger.transition('ledger-race', cancelTransition);
      expect(fence).toMatchObject({ kind: 'applied', job: { status: 'cancelled' } });
      await waitForCondition(async () => changeEvents(sse.events).length >= 2);
      expect(
        changeEvents(sse.events).map((event) =>
          event.type === 'job_updated' ? [event.type, event.job.status] : [event.type],
        ),
      ).toEqual([
        ['job_updated', 'queued_download'],
        ['job_updated', 'cancelled'],
      ]);
    } finally {
      sse.close();
    }
  });
});

describe('Job Ledger (persisted file)', () => {
  it('skips unreadable entries on load but keeps them in jobs.json across saves', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-ledger-'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const seeded = makeSeedJob({
        id: 'ledger-legacy',
        videoId: 'ledgerLeg01',
        defaultDownloadDir: dataDir,
        status: 'downloading',
      });
      const legacy = Object.fromEntries(Object.entries(seeded).filter(([key]) => key !== 'revision'));
      const broken = { id: 'ledger-broken', status: 'mystery' };
      await fs.writeFile(
        path.join(dataDir, 'jobs.json'),
        JSON.stringify({ version: 1, revision: 2, jobs: [legacy, broken, 'not a job'] }),
        'utf8',
      );

      const ledger = new JobLedger(dataDir, createFakeClock());
      const listed = await ledger.list();
      await ledger.flush();

      expect(listed.map((job) => [job.id, job.status, job.revision])).toEqual([
        ['ledger-legacy', 'download_failed', 3],
      ]);
      expect(warn).toHaveBeenCalledTimes(1);

      const persisted: unknown = JSON.parse(await fs.readFile(path.join(dataDir, 'jobs.json'), 'utf8'));
      const persistedJobs: unknown[] = isRecord(persisted) && Array.isArray(persisted.jobs) ? persisted.jobs : [];
      expect(persistedJobs.filter(isJob).map((job) => job.id)).toEqual(['ledger-legacy']);
      expect(persistedJobs.slice(1)).toEqual([broken, 'not a job']);
    } finally {
      warn.mockRestore();
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('reads translation progress saved before it carried a phase as the translating phase', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-ledger-'));
    try {
      const seeded = makeSeedJob({
        id: 'ledger-old-progress',
        videoId: 'ledgerOld01',
        defaultDownloadDir: dataDir,
        status: 'translation_failed',
      });
      const saved = { ...seeded, translationProgress: { completedCues: 4, totalCues: 9 } };
      await fs.writeFile(
        path.join(dataDir, 'jobs.json'),
        JSON.stringify({ version: 1, revision: seeded.revision, jobs: [saved] }),
        'utf8',
      );

      const listed = await new JobLedger(dataDir, createFakeClock()).list();

      expect(listed.map((job) => job.translationProgress)).toEqual([
        { phase: 'translating', completedCues: 4, totalCues: 9 },
      ]);
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it('keeps a saved orientation and reads Jobs saved before they carried one as landscape', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-ledger-'));
    try {
      const portrait = makeSeedJob({
        id: 'ledger-portrait',
        videoId: 'ledgerTall1',
        defaultDownloadDir: dataDir,
        orientation: 'portrait',
      });
      const older = Object.fromEntries(
        Object.entries(
          makeSeedJob({ id: 'ledger-no-orientation', videoId: 'ledgerOld02', defaultDownloadDir: dataDir }),
        ).filter(([key]) => key !== 'orientation'),
      );
      await fs.writeFile(
        path.join(dataDir, 'jobs.json'),
        JSON.stringify({ version: 1, revision: 0, jobs: [portrait, older] }),
        'utf8',
      );

      const listed = await new JobLedger(dataDir, createFakeClock()).list();

      expect(listed.map((job) => [job.id, job.orientation])).toEqual([
        ['ledger-portrait', 'portrait'],
        ['ledger-no-orientation', 'landscape'],
      ]);
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});
