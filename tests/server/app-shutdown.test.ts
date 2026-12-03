import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Job } from '../../src/shared/types.js';
import { isJob } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeferred,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
} from '../helpers/lifecycleJobs.js';
import { createDownloadJob, waitForJob } from '../helpers/downloadJobs.js';
import { readJson } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { connectSse, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

async function readPersistedJob(harness: TestAppHarness, jobId: string): Promise<Job | undefined> {
  const raw: unknown = JSON.parse(await fs.readFile(path.join(harness.dataDir, 'jobs.json'), 'utf8'));
  if (typeof raw !== 'object' || raw === null || !('jobs' in raw) || !Array.isArray(raw.jobs)) {
    throw new Error('jobs.json has no jobs array');
  }
  const jobs: unknown[] = raw.jobs;
  return jobs.filter(isJob).find((job) => job.id === jobId);
}

function abortableDownload() {
  const downloadStarted = createDeferred<void>();
  const downloadExited = createDeferred<void>();
  const fakeYtDlp = createFakeYtDlp({
    async download(_call, ctx) {
      await fs.writeFile(ctx.outputPath('f137.mp4.part'), 'partial-video', 'utf8');
      downloadStarted.resolve();
      await ctx.waitForAbort();
      downloadExited.resolve();
      return { stderr: 'ERROR: interrupted', exitCode: 1 };
    },
  });
  return { fakeYtDlp, downloadStarted, downloadExited };
}

describe('Closing the app', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  it('a download running at close writes no further Job changes once the app has stopped', async () => {
    const { fakeYtDlp, downloadStarted, downloadExited } = abortableDownload();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const job = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'closing0001' }));
    await downloadStarted.promise;
    const downloading = await waitForJob(harness.baseUrl, job.id, (current) => current.status === 'downloading');

    await harness.app.stop();
    await downloadExited.promise;
    await harness.app.jobLedger.flush();

    const persisted = await readPersistedJob(harness, job.id);
    expect(persisted?.status).toBe('downloading');
    expect(persisted?.revision).toBe(downloading.revision);
    expect(await fs.readdir(job.output.videoFolder)).toEqual([`${job.output.baseFileName}.f137.mp4.part`]);
  });

  it('a translation running at close writes no further Job changes once the app has stopped', async () => {
    const deepSeekRequested = createDeferred<void>();
    const deepSeekAborted = createDeferred<void>();
    const server = http.createServer((req, res) => {
      res.on('close', () => {
        if (!res.writableEnded) {
          deepSeekAborted.resolve();
        }
      });
      req.resume();
      req.on('end', () => deepSeekRequested.resolve());
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);

    const fakeYtDlp = createFakeYtDlp({
      download: (_call, ctx) => ({
        files: {
          [ctx.outputPath('mp4')]: 'video-bytes',
          [ctx.outputPath('en.srt')]: '1\n00:00:01,000 --> 00:00:03,000\nHello world.\n',
        },
      }),
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-closing-translation', baseUrl: `http://127.0.0.1:${boundPort(server)}` },
      }),
    });

    const jobRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'closing0003' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    expect(jobRes.status).toBe(201);
    const job = await readJson(jobRes, isJob);
    await deepSeekRequested.promise;
    const translating = await waitForJob(
      harness.baseUrl,
      job.id,
      (current) => current.status === 'translating' && current.translationProgress !== null,
    );

    await harness.app.stop();
    await deepSeekAborted.promise;
    await harness.app.jobLedger.flush();

    const persisted = await readPersistedJob(harness, job.id);
    expect(persisted?.status).toBe('translating');
    expect(persisted?.errorMessage).toBeNull();
    expect(persisted?.revision).toBe(translating.revision);
  });

  it('closes connected SSE streams and leaves every change applied before close in jobs.json', async () => {
    const { fakeYtDlp, downloadStarted } = abortableDownload();
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const job = await createDownloadJob(harness.baseUrl, makeSourceVideo({ videoId: 'closing0002' }));
      await downloadStarted.promise;
      await waitForJob(harness.baseUrl, job.id, (current) => current.status === 'downloading');

      await harness.app.stop();
      await sse.ended;

      const lastBroadcast = sse.events
        .flatMap((event) => (event.type === 'job_updated' && event.job.id === job.id ? [event.job] : []))
        .at(-1);
      expect(lastBroadcast?.status).toBe('downloading');
      expect(await readPersistedJob(harness, job.id)).toEqual(lastBroadcast);
    } finally {
      sse.close();
    }
  });
});
