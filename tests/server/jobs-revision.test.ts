import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Job, JobsListResponse } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson } from '../helpers/companionExtension.js';
import { makeSourceVideo, trackLifecycleResources, waitForCondition } from '../helpers/lifecycleJobs.js';
import { connectSse, createTestApp } from '../helpers/testEnv.js';

async function listJobs(baseUrl: string): Promise<JobsListResponse> {
  const res = await fetch(`${baseUrl}/api/jobs`);
  return readJson<JobsListResponse>(res);
}

async function createJob(baseUrl: string, videoId: string): Promise<Job> {
  const res = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      video: makeSourceVideo({ videoId, title: `Revision ${videoId}` }),
      qualityHeight: 1080,
      subtitleTrack: null,
    }),
  });
  expect(res.status).toBe(201);
  return readJson<Job>(res);
}

async function postJob(baseUrl: string, jobId: string, action: 'cancel' | 'retry-download'): Promise<Job> {
  const res = await fetch(`${baseUrl}/api/jobs/${jobId}/${action}`, { method: 'POST' });
  expect(res.status).toBe(200);
  return readJson<Job>(res);
}

async function waitForStatus(baseUrl: string, jobId: string, status: Job['status']): Promise<void> {
  await waitForCondition(async () => {
    const { jobs } = await listJobs(baseUrl);
    return jobs.find((job) => job.id === jobId)?.status === status;
  });
}

function failingDownloads() {
  return createFakeYtDlp({
    async download() {
      return { exitCode: 1, stdout: '', stderr: 'ERROR: network timeout' };
    },
  });
}

describe('Job revision (integration)', () => {
  const { harnesses } = trackLifecycleResources();

  it('stamps a created job with a revision past the previous list cutoff', async () => {
    const fakeYtDlp = createFakeYtDlp({
      async download() {
        return { exitCode: 1, stdout: '', stderr: 'ERROR: network timeout' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const before = await listJobs(harness.baseUrl);
    expect(before).toEqual({ jobs: [], revision: 0 });

    const created = await createJob(harness.baseUrl, 'revCreate01');
    expect(created.revision).toBeGreaterThan(before.revision);

    await waitForCondition(async () => {
      const { jobs } = await listJobs(harness.baseUrl);
      return jobs[0]?.status === 'download_failed';
    });
    const after = await listJobs(harness.baseUrl);
    expect(after.revision).toBeGreaterThan(created.revision);
    expect(after.jobs[0]?.revision).toBe(after.revision);
  });

  it('advances job revisions and the list cutoff on cancel, retry and delete', async () => {
    const fakeYtDlp = createFakeYtDlp({
      async download(_call, ctx) {
        await new Promise<void>((resolve) => {
          ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { exitCode: 1, stdout: '', stderr: 'aborted' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const created = await createJob(harness.baseUrl, 'revCancel01');
    await waitForStatus(harness.baseUrl, created.id, 'downloading');
    const beforeCancel = await listJobs(harness.baseUrl);

    const cancelled = await postJob(harness.baseUrl, created.id, 'cancel');
    expect(cancelled.revision).toBeGreaterThan(beforeCancel.revision);
    const afterCancel = await listJobs(harness.baseUrl);
    expect(afterCancel.revision).toBeGreaterThanOrEqual(cancelled.revision);

    const retried = await postJob(harness.baseUrl, created.id, 'retry-download');
    expect(retried.revision).toBeGreaterThan(afterCancel.revision);
    await waitForStatus(harness.baseUrl, created.id, 'downloading');
    await postJob(harness.baseUrl, created.id, 'cancel');
    await waitForStatus(harness.baseUrl, created.id, 'cancelled');
    const beforeDelete = await listJobs(harness.baseUrl);
    expect(beforeDelete.revision).toBeGreaterThan(retried.revision);

    const deleteRes = await fetch(`${harness.baseUrl}/api/jobs/${created.id}`, { method: 'DELETE' });
    expect(deleteRes.status).toBe(200);
    const afterDelete = await listJobs(harness.baseUrl);
    expect(afterDelete.jobs).toEqual([]);
    expect(afterDelete.revision).toBeGreaterThan(beforeDelete.revision);
  });

  it('sends the list cutoff revision with the SSE snapshot', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingDownloads() });
    harnesses.push(harness);
    const created = await createJob(harness.baseUrl, 'revSse00001');
    await waitForStatus(harness.baseUrl, created.id, 'download_failed');
    const listed = await listJobs(harness.baseUrl);

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;
      expect(sse.events[0]).toEqual({ type: 'snapshot', jobs: listed.jobs, revision: listed.revision });
    } finally {
      sse.close();
    }
  });

  it('keeps counting up after a restart instead of starting over at 0', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingDownloads() });
    harnesses.push(harness);
    const first = await createJob(harness.baseUrl, 'revRestart1');
    await waitForStatus(harness.baseUrl, first.id, 'download_failed');
    await fetch(`${harness.baseUrl}/api/jobs/${first.id}`, { method: 'DELETE' });
    const beforeRestart = await listJobs(harness.baseUrl);
    expect(beforeRestart.jobs).toEqual([]);

    await harness.restart();

    expect(await listJobs(harness.baseUrl)).toEqual(beforeRestart);
    const second = await createJob(harness.baseUrl, 'revRestart2');
    expect(second.revision).toBeGreaterThan(beforeRestart.revision);
  });

  it('loads a jobs.json written before revisions existed', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingDownloads() });
    harnesses.push(harness);
    const created = await createJob(harness.baseUrl, 'revLegacy01');
    await waitForStatus(harness.baseUrl, created.id, 'download_failed');
    const { jobs } = await listJobs(harness.baseUrl);

    const jobsFilePath = path.join(harness.dataDir, 'jobs.json');
    const legacyJobs = jobs.map(({ revision: _revision, ...job }) => job);
    await fs.writeFile(jobsFilePath, JSON.stringify({ version: 1, jobs: legacyJobs }), 'utf8');
    await harness.restart();

    const loaded = await listJobs(harness.baseUrl);
    expect(loaded).toEqual({ jobs: jobs.map((job) => ({ ...job, revision: 0 })), revision: 0 });
    const next = await createJob(harness.baseUrl, 'revLegacy02');
    expect(next.revision).toBe(1);
  });
});
