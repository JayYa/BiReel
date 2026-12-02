import fs from 'node:fs/promises';
import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { isJob } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeferred,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
} from '../helpers/lifecycleJobs.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { readJson } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createTestApp } from '../helpers/testEnv.js';

describe('Translation Stage', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  it('closing the app aborts the running translation and writes no Bilingual Subtitle', async () => {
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
        video: makeSourceVideo({ videoId: 'closeTrans1', title: 'Closing Translation' }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    expect(jobRes.status).toBe(201);
    const job = await readJson(jobRes, isJob);
    await waitForJob(harness.baseUrl, job.id, (current) => current.status === 'translating');
    await deepSeekRequested.promise;

    await harness.app.stop();

    await deepSeekAborted.promise;
    const entries = await fs.readdir(job.output.videoFolder);
    expect(entries.some((name) => name.endsWith('.ass'))).toBe(false);
  });
});
