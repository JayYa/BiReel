import { describe, expect, it } from 'vitest';
import { cancelTransition, retryDownloadTransition } from '../../src/shared/jobLifecycle.js';
import type { Job, JobSseEvent } from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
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
        event.type === 'job_updated'
          ? [event.job.status, event.job.revision, event.job.updatedAt]
          : [event.type],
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
      expect(await readJson<{ code: string }>(retry)).toMatchObject({ code: 'TRANSLATION_NOT_APPLICABLE' });

      const listed = await readJson<{ jobs: Job[]; revision: number }>(
        await fetch(`${harness.baseUrl}/api/jobs`),
      );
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

      const removed = await ledger.remove('ledger-race');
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
