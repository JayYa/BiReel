import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Job } from '../../src/shared/types.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { holdFsCallFor } from '../helpers/fsFailure.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { createDeferred, makeEnglishTrack, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createTestApp } from '../helpers/testEnv.js';

const BLOCKER_CUE = 'Blocker cue.';
const QUEUED_CUE = 'Queued cue.';
const LATER_CUE = 'Later cue.';

interface SeededTranslation {
  job: Job;
  sourceSubtitlePath: string;
  cueText: string;
}

function seedFailedTranslation(id: string, videoId: string, defaultDownloadDir: string, cueText: string) {
  const seeded = makeSeedJob({
    id,
    videoId,
    defaultDownloadDir,
    status: 'translation_failed',
    subtitleTrack: makeEnglishTrack(),
    errorMessage: '翻译失败：Insufficient Balance',
  });
  const sourceSubtitlePath = path.join(seeded.output.videoFolder, `${seeded.output.baseFileName}.en.srt`);
  return { job: { ...seeded, output: { ...seeded.output, sourceSubtitlePath } }, sourceSubtitlePath, cueText };
}

describe('Translation Stage preconditions', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a Job cancelled while its translation start gathers preconditions stays cancelled and never translates', async () => {
    const blockerReached = createDeferred();
    const releaseBlocker = createDeferred();
    const requestBodies: string[] = [];
    const stubServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += String(chunk);
      });
      req.on('end', () => {
        requestBodies.push(body);
        const held = body.includes(BLOCKER_CUE) ? releaseBlocker.promise : Promise.resolve();
        if (body.includes(BLOCKER_CUE)) {
          blockerReached.resolve();
        }
        held.then(
          () => {
            res.statusCode = 402;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
          },
          () => {},
        );
      });
    });
    rawServers.push(stubServer);
    await listenOnFetchSafePort(stubServer);

    let seeded: SeededTranslation[] = [];
    const harness = await createTestApp({
      jobs: ({ defaultDownloadDir }) => {
        seeded = [
          seedFailedTranslation('blocker-translation', 'blockTr0001', defaultDownloadDir, BLOCKER_CUE),
          seedFailedTranslation('queued-translation', 'queueTr0001', defaultDownloadDir, QUEUED_CUE),
          seedFailedTranslation('later-translation', 'laterTr0001', defaultDownloadDir, LATER_CUE),
        ];
        return seeded.map(({ job }) => job);
      },
    });
    harnesses.push(harness);
    for (const { sourceSubtitlePath, cueText } of seeded) {
      await fs.mkdir(path.dirname(sourceSubtitlePath), { recursive: true });
      await fs.writeFile(sourceSubtitlePath, `1\n00:00:01,000 --> 00:00:03,000\n${cueText}\n`, 'utf8');
    }
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-held', baseUrl: `http://127.0.0.1:${boundPort(stubServer)}` } }),
    });
    const retryTranslation = (id: string) =>
      fetch(`${harness.baseUrl}/api/jobs/${id}/retry-translation`, { method: 'POST' });

    expect((await retryTranslation('blocker-translation')).status).toBe(200);
    await blockerReached.promise;
    expect((await retryTranslation('queued-translation')).status).toBe(200);

    const queuedSubtitle = seeded.find(({ job }) => job.id === 'queued-translation')?.sourceSubtitlePath ?? '';
    const held = holdFsCallFor('stat', queuedSubtitle);
    releaseBlocker.resolve();
    await held.reached;

    const cancelRes = await fetch(`${harness.baseUrl}/api/jobs/queued-translation/cancel`, { method: 'POST' });
    expect(cancelRes.status).toBe(200);
    held.release();

    expect((await retryTranslation('later-translation')).status).toBe(200);
    await waitForJob(harness.baseUrl, 'later-translation', (job) => job.status === 'translation_failed');
    const cancelled = await waitForJob(harness.baseUrl, 'queued-translation', () => true);
    expect(cancelled.status).toBe('cancelled');
    expect(requestBodies.some((body) => body.includes(QUEUED_CUE))).toBe(false);
  });
});
