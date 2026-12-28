import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { Job, JobSseEvent } from '../../src/shared/types.js';
import { bilingualJob, videoOnlyJob, fakeFfmpeg } from '../helpers/fakeFfmpeg.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { createDeferred } from '../helpers/lifecycleJobs.js';
import { required } from '../helpers/narrow.js';
import { createTestApp } from '../helpers/testEnv.js';

function exported(job: Job, id: string) {
  return {
    ...job,
    id,
    output: {
      ...job.output,
      exportVideoPath: path.join(job.output.videoFolder, job.output.baseFileName + '.export.mp4'),
    },
  };
}

it('preserves a sibling Exported Video and blocks conflicting Job Commands until export stops', async () => {
  const { hostPlatform, calls } = fakeFfmpeg();
  const app = await createTestApp({
    hostPlatform,
    jobs: ({ defaultDownloadDir }) => {
      const job = bilingualJob(defaultDownloadDir);
      const sibling = exported(job, 'sibling');
      const retry = { ...job, id: 'download', status: 'download_failed' as const };
      const translation = {
        ...job,
        id: 'translation',
        status: 'translation_failed' as const,
        output: {
          ...job.output,
          videoFolder: job.output.videoFolder + '/.',
          sourceSubtitlePath: path.join(job.output.videoFolder, 'english.srt'),
        },
      };
      return [job, sibling, retry, translation];
    },
  });
  onTestFinished(app.cleanup);
  const { jobs, settings } = app.app;
  await settings.update({ deepseek: { apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1' } });
  const sibling = required(await jobs.getJob('sibling'));
  const file = required(sibling.output.exportVideoPath);
  await fs.writeFile(file, 'previous');
  const translation = required(await jobs.getJob('translation'));
  await fs.writeFile(required(translation.output.sourceSubtitlePath), 'invalid subtitle');
  await jobs.exportJob('export1', { revision: 0 });
  await expect.poll(() => calls.length).toBe(1);
  expect(await jobs.getJob('sibling')).toEqual(sibling);
  expect(await fs.readFile(file, 'utf8')).toBe('previous');
  await expect(jobs.retryDownloadJob('download')).rejects.toMatchObject({ code: 'JOB_IS_ACTIVE' });
  await expect(jobs.retryTranslationJob('translation')).rejects.toMatchObject({ code: 'JOB_IS_ACTIVE' });
  await expect(jobs.deleteJob('translation', { deleteFiles: true })).rejects.toMatchObject({
    code: 'VIDEO_FOLDER_IN_USE',
  });
  await expect(jobs.deleteJob('sibling', { deleteFiles: true })).rejects.toMatchObject({ code: 'VIDEO_FOLDER_IN_USE' });
  await jobs.cancelJob('export1');
  await expect(jobs.deleteJob('sibling', { deleteFiles: true })).resolves.toMatchObject({ deletedFiles: true });
});

it('invalidates a sibling Exported Video when retrying a failed translation', async () => {
  const app = await createTestApp({
    jobs: ({ defaultDownloadDir }) => {
      const job = bilingualJob(defaultDownloadDir);
      job.output.sourceSubtitlePath = path.join(job.output.videoFolder, 'english.srt');
      return [{ ...job, status: 'translation_failed' }, exported(job, 'sibling')];
    },
  });
  onTestFinished(app.cleanup);
  const { jobs, settings } = app.app;
  await settings.update({ deepseek: { apiKey: 'sk-test', baseUrl: 'http://127.0.0.1:1' } });
  const sibling = required(await jobs.getJob('sibling'));
  const file = required(sibling.output.exportVideoPath);
  await fs.writeFile(file, 'previous');
  await fs.writeFile(required(sibling.output.sourceSubtitlePath), 'invalid subtitle');
  const events: JobSseEvent[] = [];
  jobs.subscribe((event) => events.push(event));
  const queued = await jobs.retryTranslationJob('export1');
  expect(events.slice(0, 2)).toMatchObject([
    { type: 'job_updated', job: { id: 'sibling', revision: 1, output: { exportVideoPath: null } } },
    { type: 'job_updated', job: { id: 'export1', revision: 2, status: 'queued_translation' } },
  ]);
  expect(queued.revision).toBe(2);
  await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('clears stale Exported Videos in both Video Folders on download retry', async () => {
  const app = await createTestApp({
    fakeYtDlp: createFakeYtDlp({ download: () => ({ exitCode: 1, stderr: 'offline' }) }),
    jobs: ({ defaultDownloadDir }) => {
      const old = videoOnlyJob(path.join(defaultDownloadDir, 'old'));
      return [
        { ...old, status: 'download_failed' },
        exported(old, 'old'),
        exported(videoOnlyJob(defaultDownloadDir), 'new'),
      ];
    },
  });
  onTestFinished(app.cleanup);
  const { jobs } = app.app;
  const before = await jobs.listJobs();
  const files = before.jobs.flatMap((job) => (job.output.exportVideoPath ? [job.output.exportVideoPath] : []));
  expect(files).toHaveLength(2);
  for (const file of files) await fs.writeFile(file, 'previous');
  const events: JobSseEvent[] = [];
  jobs.subscribe((event) => events.push(event));
  const queued = await jobs.retryDownloadJob('plain');
  expect(events.slice(0, 3)).toMatchObject(
    ['old', 'new', 'plain'].map((id, index) => ({
      type: 'job_updated',
      job: { id, revision: index + 1, output: { exportVideoPath: null } },
    })),
  );
  expect(queued.revision).toBe(3);
  for (const file of files) await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(before.jobs.filter((job) => job.output.exportVideoPath)).toHaveLength(2);
});

it.each([true, false])(
  'rechecks the destination when a queued download moves to another Video Folder (busy=%s)',
  async (busy) => {
    const started = createDeferred();
    const release = createDeferred();
    const { hostPlatform, calls } = fakeFfmpeg();
    const app = await createTestApp({
      hostPlatform,
      fakeYtDlp: createFakeYtDlp({
        download: async (call, ctx) => {
          if (call.url?.includes('blocker')) {
            started.resolve();
            await release.promise;
          }
          return { files: { [ctx.outputPath('mp4')]: 'video' } };
        },
      }),
      jobs: ({ defaultDownloadDir }) => {
        const old = videoOnlyJob(defaultDownloadDir);
        const next = videoOnlyJob(path.join(defaultDownloadDir, 'new'));
        return [
          { ...makeSeedJob({ id: 'blocker', videoId: 'blocker0001', defaultDownloadDir }), status: 'download_failed' },
          { ...old, status: 'download_failed' },
          exported(old, 'old'),
          exported(next, 'new'),
        ];
      },
    });
    onTestFinished(async () => {
      release.resolve();
      await app.cleanup();
    });
    const { jobs, settings } = app.app;
    const old = required(await jobs.getJob('old'));
    const next = required(await jobs.getJob('new'));
    const file = required(next.output.exportVideoPath);
    await fs.writeFile(file, 'previous');
    await jobs.retryDownloadJob('blocker');
    await started.promise;
    const queued = await jobs.retryDownloadJob('plain');
    const originalFile = required(old.output.exportVideoPath);
    await fs.writeFile(originalFile, 'untouched');
    if (busy) {
      await jobs.exportJob('new', { revision: next.revision });
      await expect.poll(() => calls.length).toBe(1);
    }
    await settings.update({ defaultDownloadDir: path.join(app.defaultDownloadDir, 'new') });
    release.resolve();
    await expect
      .poll(() => jobs.getJob('plain'))
      .toMatchObject({
        status: busy ? 'download_failed' : 'completed',
        output: { videoFolder: busy ? queued.output.videoFolder : next.output.videoFolder },
      });
    expect(await fs.readFile(originalFile, 'utf8')).toBe('untouched');
    if (busy) expect(await fs.readFile(file, 'utf8')).toBe('previous');
    else {
      await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await jobs.getJob('new'))?.output.exportVideoPath).toBeNull();
    }
  },
);
