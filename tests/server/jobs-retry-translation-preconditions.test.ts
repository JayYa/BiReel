import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isApiErrorResponse, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { holdFsCallFor } from '../helpers/fsFailure.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { makeEnglishTrack, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { readJson } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createTestApp } from '../helpers/testEnv.js';

describe('retry translation preconditions', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses retry translation with 409 JOB_CHANGED when the Job changed while its preconditions were gathered, and keeps the changed Job', async () => {
    const stubServer = http.createServer((_req, res) => {
      res.statusCode = 402;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
    });
    rawServers.push(stubServer);
    await listenOnFetchSafePort(stubServer);

    let sourceSubtitlePath = '';
    const harness = await createTestApp({
      jobs: ({ defaultDownloadDir }) => {
        const seeded = makeSeedJob({
          id: 'stale-retry-translation',
          videoId: 'staleRtr001',
          defaultDownloadDir,
          status: 'translation_failed',
          subtitleTrack: makeEnglishTrack(),
          errorMessage: '翻译失败：Insufficient Balance',
        });
        sourceSubtitlePath = path.join(seeded.output.videoFolder, `${seeded.output.baseFileName}.en.srt`);
        return [{ ...seeded, output: { ...seeded.output, sourceSubtitlePath } }];
      },
    });
    harnesses.push(harness);
    await fs.mkdir(path.dirname(sourceSubtitlePath), { recursive: true });
    await fs.writeFile(sourceSubtitlePath, '1\n00:00:01,000 --> 00:00:03,000\nStale facts.\n', 'utf8');
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-stale', baseUrl: `http://127.0.0.1:${boundPort(stubServer)}` } }),
    });

    const held = holdFsCallFor('stat', sourceSubtitlePath);
    const staleRetry = fetch(`${harness.baseUrl}/api/jobs/stale-retry-translation/retry-translation`, {
      method: 'POST',
    });
    await held.reached;

    const freshRetry = await fetch(`${harness.baseUrl}/api/jobs/stale-retry-translation/retry-translation`, {
      method: 'POST',
    });
    expect(freshRetry.status).toBe(200);
    const changed = await waitForJob(
      harness.baseUrl,
      'stale-retry-translation',
      (job) => job.status === 'translation_failed' && job.revision > 0,
    );

    held.release();
    const staleRes = await staleRetry;

    expect(staleRes.status).toBe(409);
    expect(await readJson(staleRes, isApiErrorResponse)).toEqual({
      error: '任务状态已变化，请刷新后重试',
      code: 'JOB_CHANGED',
    });
    const after = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
    expect(after.jobs.find((j) => j.id === 'stale-retry-translation')).toEqual(changed);
  });
});
