import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Job, JobsListResponse } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson } from '../helpers/companionExtension.js';
import {
  extractOutputBase,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
} from '../helpers/lifecycleJobs.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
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

async function postJob(
  baseUrl: string,
  jobId: string,
  action: 'cancel' | 'retry-download' | 'retry-translation',
): Promise<Job> {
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
  const { harnesses, rawServers } = trackLifecycleResources();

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

  it('advances the job revision and the list cutoff on a retry-translation-only write', async () => {
    const deepseekStub = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        res.statusCode = 402;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
      });
    });
    rawServers.push(deepseekStub);
    await listenOnFetchSafePort(deepseekStub);
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nHello.\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-rev-retry', baseUrl: `http://127.0.0.1:${boundPort(deepseekStub)}` },
      }),
    });
    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'revRetryTr1', title: 'Revision retry translation' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    const created = await readJson<Job>(res);
    await waitForStatus(harness.baseUrl, created.id, 'translation_failed');
    const beforeRetry = await listJobs(harness.baseUrl);

    const retried = await postJob(harness.baseUrl, created.id, 'retry-translation');

    expect(retried.status).toBe('queued_translation');
    expect(retried.revision).toBeGreaterThan(beforeRetry.revision);
    const afterRetry = await listJobs(harness.baseUrl);
    expect(afterRetry.revision).toBeGreaterThanOrEqual(retried.revision);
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

  it('fails Jobs interrupted mid-Stage on restart and advances their revisions', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingDownloads() });
    harnesses.push(harness);
    const created = await createJob(harness.baseUrl, 'revRecover1');
    await waitForStatus(harness.baseUrl, created.id, 'download_failed');
    const [template] = (await listJobs(harness.baseUrl)).jobs;
    if (!template) throw new Error('expected a Job to copy');

    await harness.app.jobLedger.flush();
    const interrupted: Job['status'][] = ['queued_download', 'downloading', 'queued_translation', 'translating'];
    const seeded = interrupted.map((status, i) => ({
      ...template,
      id: `recover-${status}`,
      status,
      errorMessage: null,
      revision: 10 + i,
    }));
    const jobsFilePath = path.join(harness.dataDir, 'jobs.json');
    await fs.writeFile(jobsFilePath, JSON.stringify({ version: 1, revision: 13, jobs: seeded }), 'utf8');
    await harness.restart();

    const loaded = await listJobs(harness.baseUrl);
    const byId = new Map(loaded.jobs.map((job) => [job.id, job]));
    expect(
      interrupted.map((status) => {
        const job = byId.get(`recover-${status}`);
        return [status, job?.status, job?.errorMessage];
      }),
    ).toEqual([
      ['queued_download', 'download_failed', '服务重启导致下载中断，可重试下载'],
      ['downloading', 'download_failed', '服务重启导致下载中断，可重试下载'],
      ['queued_translation', 'translation_failed', '服务重启导致翻译中断，可仅重试翻译'],
      ['translating', 'translation_failed', '服务重启导致翻译中断，可仅重试翻译'],
    ]);
    for (const job of loaded.jobs) {
      expect(job.revision).toBeGreaterThan(13);
    }
    expect(loaded.revision).toBe(17);

    await harness.restart();
    expect(await listJobs(harness.baseUrl)).toEqual(loaded);
  });

  it('loads a jobs.json written before revisions existed', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingDownloads() });
    harnesses.push(harness);
    const created = await createJob(harness.baseUrl, 'revLegacy01');
    await waitForStatus(harness.baseUrl, created.id, 'download_failed');
    const { jobs } = await listJobs(harness.baseUrl);

    await harness.app.jobLedger.flush();
    const jobsFilePath = path.join(harness.dataDir, 'jobs.json');
    const legacyJobs = jobs.map(({ revision: _revision, ...job }) => job);
    await fs.writeFile(jobsFilePath, JSON.stringify({ version: 1, jobs: legacyJobs }), 'utf8');
    await harness.restart();

    const loaded = await listJobs(harness.baseUrl);
    expect(loaded).toEqual({ jobs: jobs.map((job) => ({ ...job, revision: 0 })), revision: 0 });
    const next = await createJob(harness.baseUrl, 'revLegacy02');
    expect(next.revision).toBe(1);
  });

  it('resumes counting past the highest Job revision when the file cutoff lags behind it', async () => {
    const harness = await createTestApp({ fakeYtDlp: failingDownloads() });
    harnesses.push(harness);
    const created = await createJob(harness.baseUrl, 'revLagging1');
    await waitForStatus(harness.baseUrl, created.id, 'download_failed');
    const { jobs } = await listJobs(harness.baseUrl);

    await harness.app.jobLedger.flush();
    const jobsFilePath = path.join(harness.dataDir, 'jobs.json');
    const aheadJobs = jobs.map((job) => ({ ...job, revision: 40 }));
    await fs.writeFile(jobsFilePath, JSON.stringify({ version: 1, revision: 3, jobs: aheadJobs }), 'utf8');
    await harness.restart();

    expect((await listJobs(harness.baseUrl)).revision).toBe(40);
    const next = await createJob(harness.baseUrl, 'revLagging2');
    expect(next.revision).toBe(41);
  });
});
