import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Job, JobsListResponse } from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import {
  createDeferred,
  extractOutputBase,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
} from '../helpers/lifecycleJobs.js';
import { connectSse, createTestApp } from '../helpers/testEnv.js';

describe('Job lifecycle: delete (integration)', () => {
  const { harnesses } = trackLifecycleResources();

  it('protects active jobs from deletion, defaults to keeping VideoFolder on disk, and optionally deletes VideoFolder safely', async () => {
    const activeStarted = createDeferred<void>();

    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        const outputBase = extractOutputBase(call.argv);
        const url = call.url ?? '';
        if (url.includes('activeDel01')) {
          activeStarted.resolve();
          await new Promise<void>((resolve) => {
            ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return { exitCode: 1, stdout: '', stderr: 'aborted' };
        }
        await fs.writeFile(`${outputBase}.mp4`, 'video-file-content', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const keepRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'keepDisk001', title: 'Keep Disk Video' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const keepJob = (await keepRes.json()) as Job;

      const purgeRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'purgeDir002', title: 'Purge Folder Video' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const purgeJob = (await purgeRes.json()) as Job;

      await waitForCondition(async () => {
        const res = await fetch(`${harness.baseUrl}/api/jobs`);
        const data = (await res.json()) as JobsListResponse;
        return (
          data.jobs.find((j) => j.id === keepJob.id)?.status === 'completed' &&
          data.jobs.find((j) => j.id === purgeJob.id)?.status === 'completed'
        );
      });

      const activeRes = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'activeDel01', title: 'Active Protected Job' }),
          qualityHeight: 1080,
          subtitleTrack: null,
        }),
      });
      const activeJob = (await activeRes.json()) as Job;
      await activeStarted.promise;

      const deleteActiveRes = await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}`, {
        method: 'DELETE',
      });
      expect(deleteActiveRes.status).toBe(409);
      expect(await deleteActiveRes.json()).toMatchObject({ code: 'JOB_IS_ACTIVE' });

      await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}/cancel`, { method: 'POST' });

      const delKeepRes = await fetch(`${harness.baseUrl}/api/jobs/${keepJob.id}`, {
        method: 'DELETE',
      });
      expect(delKeepRes.status).toBe(200);
      const delKeepBody = (await delKeepRes.json()) as {
        ok: true;
        jobId: string;
        deletedFiles: boolean;
      };
      expect(delKeepBody).toEqual({ ok: true, jobId: keepJob.id, deletedFiles: false });

      await expect(
        fs.access(path.join(keepJob.output.videoFolder, `${keepJob.output.baseFileName}.mp4`)),
      ).resolves.toBeUndefined();

      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_deleted' && ev.jobId === keepJob.id),
      );

      const delPurgeRes = await fetch(
        `${harness.baseUrl}/api/jobs/${purgeJob.id}?deleteFiles=true`,
        { method: 'DELETE' },
      );
      expect(delPurgeRes.status).toBe(200);
      const delPurgeBody = (await delPurgeRes.json()) as {
        ok: true;
        jobId: string;
        deletedFiles: boolean;
      };
      expect(delPurgeBody).toEqual({ ok: true, jobId: purgeJob.id, deletedFiles: true });

      await expect(fs.access(purgeJob.output.videoFolder)).rejects.toThrow();
      await expect(fs.access(keepJob.output.videoFolder)).resolves.toBeUndefined();

      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_deleted' && ev.jobId === purgeJob.id),
      );

      const delMissingRes = await fetch(`${harness.baseUrl}/api/jobs/does-not-exist`, {
        method: 'DELETE',
      });
      expect(delMissingRes.status).toBe(404);

      await harness.restart();
      const jobsAfterRes = await fetch(`${harness.baseUrl}/api/jobs`);
      const jobsAfter = await readJson<JobsListResponse>(jobsAfterRes);
      expect(jobsAfter.jobs.some((j) => j.id === keepJob.id)).toBe(false);
      expect(jobsAfter.jobs.some((j) => j.id === purgeJob.id)).toBe(false);
    } finally {
      sse.close();
    }
  });

  it('refuses to delete the download root when a job records it as its VideoFolder', async () => {
    const jobId = 'seeded-root-folder';
    const harness = await createTestApp({
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: jobId,
          videoId: 'rootFolder1',
          defaultDownloadDir,
          videoFolder: defaultDownloadDir,
        }),
      ],
    });
    harnesses.push(harness);
    const siblingFolder = path.join(harness.defaultDownloadDir, 'Other Video [otherVideo1]');
    await fs.mkdir(siblingFolder, { recursive: true });

    const unsafeDelRes = await fetch(`${harness.baseUrl}/api/jobs/${jobId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteFiles: true }),
    });
    expect(unsafeDelRes.status).toBe(400);
    expect(await unsafeDelRes.json()).toMatchObject({ code: 'UNSAFE_VIDEO_FOLDER_PATH' });
    await expect(fs.access(harness.defaultDownloadDir)).resolves.toBeUndefined();
    await expect(fs.access(siblingFolder)).resolves.toBeUndefined();
  });

  it('refuses to delete a VideoFolder shared with an active job when paths differ only by case', async () => {
    const activeStarted = createDeferred<void>();
    const fakeYtDlp = createFakeYtDlp({
      async download(call, ctx) {
        const outputBase = extractOutputBase(call.argv);
        if (call.argv.some((arg) => arg.includes('CASE SHARED VIDEO'))) {
          activeStarted.resolve();
          await new Promise<void>((resolve) => {
            ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          return { exitCode: 1, stdout: '', stderr: 'aborted' };
        }
        await fs.writeFile(`${outputBase}.mp4`, 'video-file-content', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const doneRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'caseShared1', title: 'Case Shared Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const doneJob = (await doneRes.json()) as Job;
    await waitForCondition(async () => {
      const res = await fetch(`${harness.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      return data.jobs.find((j) => j.id === doneJob.id)?.status === 'completed';
    });

    const activeRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'caseShared1', title: 'CASE SHARED VIDEO' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const activeJob = (await activeRes.json()) as Job;
    await activeStarted.promise;

    const folder = doneJob.output.videoFolder;
    expect(activeJob.output.videoFolder).not.toBe(folder);
    expect(activeJob.output.videoFolder.toLowerCase()).toBe(folder.toLowerCase());

    const delRes = await fetch(`${harness.baseUrl}/api/jobs/${doneJob.id}?deleteFiles=true`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(409);
    expect(await delRes.json()).toMatchObject({ code: 'VIDEO_FOLDER_IN_USE' });
    await expect(fs.access(folder)).resolves.toBeUndefined();

    await fetch(`${harness.baseUrl}/api/jobs/${activeJob.id}/cancel`, { method: 'POST' });
  });

  it('rejects deleting files for a job whose VideoFolder was never recorded and keeps the job', async () => {
    const jobId = 'seeded-no-folder';
    const harness = await createTestApp({
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({ id: jobId, videoId: 'noFolder001', defaultDownloadDir, videoFolder: '' }),
      ],
    });
    harnesses.push(harness);

    const delRes = await fetch(`${harness.baseUrl}/api/jobs/${jobId}?deleteFiles=true`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(400);
    expect(await delRes.json()).toMatchObject({
      code: 'UNSAFE_VIDEO_FOLDER_PATH',
      error: '任务记录中的本地文件夹路径无效，已阻止删除磁盘目录以防误删。',
    });
    const { jobs } = await readJson<JobsListResponse>(await fetch(`${harness.baseUrl}/api/jobs`));
    expect(jobs.map((j) => j.id)).toEqual([jobId]);
  });
});
