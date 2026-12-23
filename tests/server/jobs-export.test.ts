import { expect, it } from 'vitest';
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
