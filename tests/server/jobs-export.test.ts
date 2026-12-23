import { expect, it } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import { connectSse, createTestApp } from '../helpers/testEnv.js';
import { bilingualJob, chineseJob, fakeFfmpeg, videoOnlyJob } from '../helpers/fakeFfmpeg.js';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { readJson, required } from '../helpers/narrow.js';

it.each(['success', 'failure', 'cancel'])('preserves SRT and removes temporary Chinese ASS on %s', async (outcome) => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({ hostPlatform, jobs: ({ defaultDownloadDir }) => [chineseJob(defaultDownloadDir)] });
  try {
    const current = async () =>
      required((await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse)).jobs[0]);
    const { output } = await current();
    const srt = required(output.chineseSubtitlePath);
    const original = await fs.readFile(srt);
    const url = app.baseUrl + '/api/jobs/chinese/';
    const res = await fetch(url + 'export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 0 }),
    });
    expect(await readJson(res, isJob)).toMatchObject({ status: 'queued_export' });
    await expect.poll(() => calls.length).toBe(1);
    const { args, child, temp } = required(calls[0]);
    const filter = required(args[args.indexOf('-vf') + 1]);
    expect(filter).toMatch(/^ass=filename=.*\.ass$/);
    const ass = path.join(output.videoFolder, filter.slice('ass=filename='.length));
    const content = await fs.readFile(ass, 'utf8');
    expect(content).toContain('PlayResY: 1920');
    expect(content).toContain('你好');
    expect(content).not.toContain('SourceSub');
    if (outcome === 'cancel') expect((await fetch(url + 'cancel', { method: 'POST' })).ok).toBe(true);
    else child.finish(outcome === 'success' ? 0 : 1);
    await expect.poll(async () => (await current()).status).toBe(outcome === 'failure' ? 'export_failed' : 'completed');
    for (const file of [temp, ass]) await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(srt)).toEqual(original);
    const target = path.join(output.videoFolder, output.baseFileName + '.export.mp4');
    if (outcome === 'success') expect(await fs.readFile(target, 'utf8')).toBe('encoded');
    else await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await app.cleanup();
  }
});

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

it.each([
  ['h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive)', 'aac', 'copy', 'copy'],
  ['vp9, yuv420p', 'opus', 'libx264', 'aac'],
  ['h264 (High 10), yuv420p10le', 'aac', 'libx264', 'copy'],
  ['h264, yuv420p', 'opus', 'copy', 'aac'],
])('exports %s and %s without subtitles', async (video, audio, vCodec, aCodec) => {
  const { hostPlatform, calls } = fakeFfmpeg(audio, video, ' ... scale V->V');
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir }) => [videoOnlyJob(defaultDownloadDir)],
  });
  try {
    const response = await fetch(app.baseUrl + '/api/jobs/plain/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 0 }),
    });
    expect(await readJson(response, isJob)).toMatchObject({ status: 'queued_export' });
    await expect.poll(() => calls.length).toBe(1);
    const { args, child, temp } = required(calls[0]);
    child.finish(0);
    expect(args).not.toContain('-vf');
    expect(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2)).toEqual(['-c:v', vCodec]);
    expect(args[args.indexOf('-c:a') + 1]).toBe(aCodec);
    expect(args.slice(-3, -1)).toEqual(['-movflags', '+faststart']);
    if (vCodec === 'copy') expect(args).not.toContain('-crf');
    else expect(args).toEqual(expect.arrayContaining(['18', 'medium', 'high', 'yuv420p', 'cfr', '60', 'bt709']));
    if (aCodec === 'aac') expect(args).toEqual(expect.arrayContaining(['aac_low', '48000', '-ac', '2', '320k']));
    const target = path.join(path.dirname(temp), 'Seeded plain.export.mp4');
    await expect.poll(() => fs.readFile(target, 'utf8')).toBe('encoded');
  } finally {
    await app.cleanup();
  }
});
