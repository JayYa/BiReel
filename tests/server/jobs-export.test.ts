import { expect, it } from 'vitest';
import { makeSourceVideo } from '../helpers/translationJobs.js';
import path from 'node:path';
import fs from 'node:fs/promises';
import { connectSse, createTestApp } from '../helpers/testEnv.js';
import { bilingualJob, fakeFfmpeg } from '../helpers/fakeFfmpeg.js';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { readJson, required } from '../helpers/narrow.js';

it('guards revisions, serializes burns, reports SSE progress and publishes only finished MP4s', async () => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir: dir }) => [bilingualJob(dir), bilingualJob(dir, 'export2')],
  });
  const sse = connectSse(app.baseUrl + '/api/events');
  try {
    await sse.ready;
    const post = (id: string, revision: number) =>
      fetch(app.baseUrl + '/api/jobs/' + id + '/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision }),
      });
    const stale = await post('export1', 1);
    expect(stale.status).toBe(409);
    expect(await readJson(stale, isApiErrorResponse)).toMatchObject({ code: 'JOB_CHANGED' });
    for (const id of ['export1', 'export2'])
      expect(await readJson(await post(id, 0), isJob)).toMatchObject({ status: 'queued_export' });
    await expect
      .poll(() => sse.events.find((e) => e.type === 'job_updated' && e.job.exportProgress))
      .toMatchObject({
        job: { status: 'exporting', exportProgress: { percent: 50, speedText: '2.5x', etaText: '00:12' } },
      });
    expect(calls).toHaveLength(1);
    const { args, temp, child } = required(calls[0]);
    const base = path.join(path.dirname(temp), "A, [B]'s export1");
    expect(args).toEqual(
      expect.arrayContaining([
        '-vf',
        'libx264',
        '-crf',
        '18',
        'medium',
        'high',
        'yuv420p',
        'bt709',
        'cfr',
        '60',
        '+faststart',
        'copy',
      ]),
    );
    expect(args[args.indexOf('-vf') + 1]).toContain('ass=');
    await expect(fs.stat(base + '.export.mp4')).rejects.toMatchObject({ code: 'ENOENT' });
    child.finish(0);
    await expect.poll(() => calls.length).toBe(2);
    required(calls[1]).child.finish(0);
    await expect
      .poll(() =>
        sse.events.find((e) => e.type === 'job_updated' && e.job.id === 'export1' && e.job.status === 'completed'),
      )
      .toMatchObject({ job: { output: { exportVideoPath: base + '.export.mp4' } } });
    expect(await fs.readFile(base + '.export.mp4', 'utf8')).toBe('encoded');
    expect(await fs.readFile(base + '.mp4', 'utf8')).toBe('original');
    expect(await fs.readFile(base + '.ass', 'utf8')).toBe('ass');
    await expect(fs.stat(temp)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect
      .poll(() => sse.events.filter((e) => e.type === 'job_updated' && e.job.status === 'completed').length)
      .toBe(2);
    sse.close();
    await app.restart();
    const restored = await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse);
    expect(restored.jobs.find((job) => job.id === 'export1')?.output.exportVideoPath).toBe(base + '.export.mp4');
  } finally {
    sse.close();
    await app.cleanup();
  }
});

it('cancels queued and running exports without replacing the previous video', async () => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir }) =>
      ['first', 'second'].map((id) => {
        const job = bilingualJob(defaultDownloadDir, id);
        job.output.exportVideoPath = path.join(job.output.videoFolder, job.title + '.export.mp4');
        return job;
      }),
  });
  const post = async (id: string, command: string) =>
    readJson(
      await fetch(app.baseUrl + '/api/jobs/' + id + '/' + command, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: 0 }),
      }),
      isJob,
    );
  try {
    const first = await post('first', 'export');
    const old = required(first.output.exportVideoPath);
    await fs.writeFile(old, 'previous');
    await expect.poll(() => calls.length).toBe(1);
    await post('second', 'export');
    for (const id of ['second', 'first']) {
      expect(await post(id, 'cancel')).toMatchObject({
        status: 'completed',
        completedAt: first.completedAt,
        exportProgress: null,
      });
    }
    const { temp, child } = required(calls[0]);
    expect(child.killed).toBe(true);
    await expect(fs.stat(temp)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(old, 'utf8')).toBe('previous');
    expect(calls).toHaveLength(1);
  } finally {
    await app.cleanup();
  }
});

it.each(['retry-download', 'retry-translation', 'start-download'])(
  'invalidates all records sharing the overwritten export on %s',
  async (command) => {
    let target = '',
      source = '';
    const app = await createTestApp({
      jobs: ({ defaultDownloadDir }) => {
        const job = bilingualJob(defaultDownloadDir);
        target = path.join(job.output.videoFolder, job.title + '.export.mp4');
        source = path.join(job.output.videoFolder, 'english.srt');
        job.output.sourceSubtitlePath = source;
        job.output.exportVideoPath = target;
        const sibling = { ...job, id: 'older' };
        if (command === 'retry-download') {
          job.status = 'download_failed';
          job.subtitleTrack = null;
        }
        if (command === 'start-download') {
          job.status = 'inspected';
          job.sourceVideo = makeSourceVideo({ videoId: job.videoId, title: job.title });
          job.output = { ...job.output, videoFolder: '', baseFileName: '', exportVideoPath: null };
        }
        return [job, sibling];
      },
    });
    try {
      await fs.writeFile(target, 'stale');
      await fs.writeFile(source, 'invalid subtitle');
      const headers = { 'Content-Type': 'application/json' };
      await fetch(app.baseUrl + '/api/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ deepseek: { apiKey: 'sk-valid-key', baseUrl: 'http://127.0.0.1:1' } }),
      });
      const response = await fetch(app.baseUrl + '/api/jobs/export1/' + command, {
        method: 'POST',
        headers,
        body: JSON.stringify({ qualityHeight: 1080, subtitleTrackId: null }),
      });
      const queued = await readJson(response, isJob);
      expect(queued.output.exportVideoPath).toBeFalsy();
      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      const { jobs } = await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse);
      expect(required(jobs.find((j) => j.id === 'older')).output.exportVideoPath).toBeFalsy();
    } finally {
      await app.cleanup();
    }
  },
);

it('recovers interrupted exports and clears only temporary export artifacts on retry', async () => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir }) =>
      (['queued_export', 'exporting'] as const).map((status) => ({
        ...bilingualJob(defaultDownloadDir, status),
        status,
      })),
  });
  try {
    const { jobs } = await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse);
    expect(jobs.map((j) => j.status)).toEqual(['export_failed', 'export_failed']);
    const job = required(jobs[0]);
    const root = job.output.videoFolder;
    const temp = path.join(root, '.7678a66b-280d-4532-81a1-3df51d39b646.tmp.');
    for (const ext of ['mp4', 'ass']) await fs.writeFile(temp + ext, 'interrupted');
    await fs.writeFile(path.join(root, 'mine.tmp.mp4'), 'mine');
    const response = await fetch(app.baseUrl + '/api/jobs/' + job.id + '/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: job.revision }),
    });
    expect(response.ok).toBe(true);
    await expect.poll(() => calls.length).toBe(1);
    for (const ext of ['mp4', 'ass']) await expect(fs.stat(temp + ext)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(root, 'mine.tmp.mp4'), 'utf8')).toBe('mine');
  } finally {
    await app.cleanup();
  }
});
