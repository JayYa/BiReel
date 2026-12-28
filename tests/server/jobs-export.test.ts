import { expect, it, vi } from 'vitest';
import { makeSourceVideo } from '../helpers/translationJobs.js';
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
    expect(
      (
        await fetch(app.baseUrl + '/api/jobs/export1/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"revision":"0"}',
        })
      ).status,
    ).toBe(400);
    const stale = await post('export1', 1);
    expect(stale.status).toBe(409);
    expect(await readJson(stale, isApiErrorResponse)).toMatchObject({
      code: 'JOB_CHANGED',
      error: '任务状态已变化，请刷新后重试',
    });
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
        '-fps_mode',
        '60',
        '+faststart',
        'copy',
      ]),
    );
    expect(args[args.indexOf('-vf') + 1]).toContain('ass=');
    expect(args).toContain('colorprim=bt709:transfer=bt709:colormatrix=bt709');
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
  'invalidates all Jobs sharing the overwritten export on %s',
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
      expect(queued.output.exportVideoPath).toBeNull();
      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      const { jobs } = await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse);
      expect(required(jobs.find((j) => j.id === 'older')).output.exportVideoPath).toBeNull();
    } finally {
      await app.cleanup();
    }
  },
);

it.each([
  ['bilingual', bilingualJob],
  ['Chinese', chineseJob],
  ['video-only', videoOnlyJob],
] as const)(
  'recovers interrupted exports and clears only temporary export artifacts on retry for %s',
  async (_, makeJob) => {
    const { hostPlatform, calls } = fakeFfmpeg();
    const app = await createTestApp({
      hostPlatform,
      jobs: ({ defaultDownloadDir }) =>
        (['queued_export', 'exporting'] as const).map((status) => ({
          ...(status === 'queued_export' ? makeJob(defaultDownloadDir) : bilingualJob(defaultDownloadDir, status)),
          status,
        })),
    });
    try {
      const { jobs } = await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse);
      expect(jobs.map((j) => j.status)).toEqual(['export_failed', 'export_failed']);
      const job = required(jobs.find((entry) => entry.id !== 'exporting'));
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
  },
);
it.each([
  ['h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive)', 'aac', 'copy', 'copy'],
  ['vp9, yuv420p', 'opus', 'libx264', 'aac'],
  ['h264 (High 10), yuv420p10le', 'aac', 'libx264', 'copy'],
  ['h264, yuv420p', 'opus', 'copy', 'aac'],
])('exports %s and %s without subtitles', async (video, audio, vCodec, aCodec) => {
  const { hostPlatform, calls } = fakeFfmpeg(audio, video, ' ... scale V->V', '5.0.3');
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
    else
      expect(args).toEqual(expect.arrayContaining(['18', 'medium', 'high', 'yuv420p', 'cfr', '-vsync', '60', 'bt709']));
    if (aCodec === 'aac') expect(args).toEqual(expect.arrayContaining(['aac_low', '48000', '-ac', '2', '320k']));
    const target = path.join(path.dirname(temp), 'Seeded plain.export.mp4');
    await expect.poll(() => fs.readFile(target, 'utf8')).toBe('encoded');
  } finally {
    await app.cleanup();
  }
});

it('allows only one simultaneous export command for jobs sharing a Video Folder', async () => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir }) => {
      const first = bilingualJob(defaultDownloadDir);
      return [first, { ...first, id: 'duplicate' }];
    },
  });
  try {
    const responses = await Promise.all(
      ['export1', 'duplicate'].map((id) =>
        fetch(app.baseUrl + '/api/jobs/' + id + '/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: 0 }),
        }),
      ),
    );
    expect(responses.filter((r) => r.ok)).toHaveLength(1);
    const blocked = required(responses.find((r) => r.status === 409));
    expect(await readJson(blocked, isApiErrorResponse)).toMatchObject({ code: 'JOB_IS_ACTIVE' });
    await expect.poll(() => calls.length).toBe(1);
  } finally {
    await app.cleanup();
  }
});

it('starts a download even when the stale Exported Video cannot be removed', async () => {
  const app = await createTestApp({
    jobs: ({ defaultDownloadDir }) => {
      const job = videoOnlyJob(defaultDownloadDir);
      job.status = 'download_failed';
      job.output.exportVideoPath = path.join(job.output.videoFolder, job.output.baseFileName + '.export.mp4');
      return [job];
    },
  });
  try {
    const current = async () =>
      required((await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse)).jobs[0]);
    const target = required((await current()).output.exportVideoPath);
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'keep.txt'), 'keep');
    const response = await fetch(app.baseUrl + '/api/jobs/plain/retry-download', { method: 'POST' });
    expect(await readJson(response, isJob)).toMatchObject({
      status: 'queued_download',
      output: { exportVideoPath: null },
    });
    await expect.poll(async () => (await current()).status).not.toBe('queued_download');
    expect(await fs.readFile(path.join(target, 'keep.txt'), 'utf8')).toBe('keep');
  } finally {
    await app.cleanup();
  }
});

it.each(['subtitle', 'ffmpeg'])('fails directly from the export queue when %s disappears', async (missing) => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir: dir }) => [videoOnlyJob(dir), bilingualJob(dir)],
  });
  const sse = connectSse(app.baseUrl + '/api/events');
  try {
    await sse.ready;
    const enqueue = async (id: string) =>
      readJson(
        await fetch(app.baseUrl + '/api/jobs/' + id + '/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"revision":0}',
        }),
        isJob,
      );
    await enqueue('plain');
    await expect.poll(() => calls.length).toBe(1);
    const queued = await enqueue('export1');
    expect(queued.status).toBe('queued_export');
    if (missing === 'subtitle') await fs.unlink(required(queued.output.bilingualSubtitlePath));
    else
      hostPlatform.commands.execFile = async () => {
        throw new Error('missing ffmpeg');
      };
    required(calls[0]).child.finish(0);
    const updates = () =>
      sse.events.flatMap((e) => (e.type === 'job_updated' && e.job.id === queued.id ? [e.job] : []));
    await expect.poll(() => updates().at(-1)?.status).toBe('export_failed');
    expect(updates().map((job) => job.status)).toEqual(['queued_export', 'export_failed']);
    expect(updates().at(-1)?.errorMessage).toContain(missing === 'subtitle' ? '未找到双语字幕' : '请安装 ffmpeg');
    expect(calls).toHaveLength(1);
  } finally {
    sse.close();
    await app.cleanup();
  }
});

it('records an Exported Video when cancellation races with a successful atomic replacement', async () => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir }) => [videoOnlyJob(defaultDownloadDir)],
  });
  const { jobs } = app.app;
  const rename = fs.rename.bind(fs);
  const cancellation = Promise.withResolvers<unknown>();
  const spy = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('.export.mp4')) {
      cancellation.resolve(jobs.cancelJob('plain').catch((error: unknown) => error));
    }
    await rename(from, to);
  });
  try {
    const queued = await jobs.exportJob('plain', { revision: 0 });
    await expect.poll(() => calls.length).toBe(1);
    required(calls[0]).child.finish(0);
    await expect(cancellation.promise).resolves.toMatchObject({ code: 'JOB_NOT_CANCELLABLE' });
    const target = path.join(queued.output.videoFolder, queued.output.baseFileName + '.export.mp4');
    expect(await fs.readFile(target, 'utf8')).toBe('encoded');
    expect((await jobs.getJob('plain'))?.output.exportVideoPath).toBe(target);
  } finally {
    spy.mockRestore();
    await app.cleanup();
  }
});
