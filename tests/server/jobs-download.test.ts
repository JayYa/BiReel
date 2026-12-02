import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { SubtitleTrack } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { readJson, required } from '../helpers/narrow.js';
import { makeDownloadSourceVideo as makeSourceVideo } from '../helpers/downloadJobs.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { createDeferred, extractTargetCues, waitForCondition } from '../helpers/translationJobs.js';

describe('Serial download queue, lossless remux, subtitle disk layout, SSE, and restart recovery', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    for (const stub of stubs.splice(0)) {
      await stub.close();
    }
    for (const server of rawServers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects job creation with clear Chinese guidance when defaultDownloadDir is invalid', async () => {
    const harness = await createTestApp();
    harnesses.push(harness);

    const invalidFilePath = path.join(harness.dataDir, 'not-a-directory.txt');
    await fs.mkdir(harness.dataDir, { recursive: true });
    await fs.writeFile(invalidFilePath, 'file', 'utf8');

    const updateRes = await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDownloadDir: invalidFilePath }),
    });
    expect(updateRes.status).toBe(200);

    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo(),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(res.status).toBe(400);
    const body = await readJson(res, isApiErrorResponse);
    expect(body.error).toMatch(/默认下载路径|默认下载目录/);
    expect(body.error).toContain('设置');
    expect(body.code).toBe('INVALID_DOWNLOAD_DIR');
  });

  it('handles 3-way subtitle disk layout (none, Chinese, non-Chinese), mkv fallback, overwrite on re-run, hand-off to translation, and open-folder', async () => {
    let attemptCount = 0;
    const stub = await createDeepSeekStubServer((req) => ({
      body: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({
                translations: extractTargetCues(req.bodyJson).map((c) => ({ index: c.index, text: `中:${c.text}` })),
              }),
            },
            finish_reason: 'stop',
          },
        ],
      },
    }));
    stubs.push(stub);

    const harness = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        download(call, ctx) {
          attemptCount += 1;
          if (call.url?.includes('zhVid000001')) {
            return {
              files: {
                [ctx.outputPath('mkv')]: 'mkv-video-v1',
                [ctx.outputPath('zh-Hant.vtt')]: 'WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n繁體中文字幕\n',
              },
            };
          }
          if (call.url?.includes('enVid000002')) {
            return {
              files: {
                [ctx.outputPath('mp4')]: 'mp4-video-en',
                [ctx.outputPath('en.vtt')]:
                  'WEBVTT\nKind: captions\n\n00:02.000 --> 00:05.250 align:start\n<c>Hello</c> world\n',
              },
            };
          }
          return { files: { [ctx.outputPath('mp4')]: 'mp4-video-v2' } };
        },
      }),
    });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-download-layout-test', baseUrl: stub.baseUrl } }),
    });

    const zhTrack: SubtitleTrack = {
      id: 'manual:zh-Hant',
      languageCode: 'zh-Hant',
      languageName: '繁体中文 (zh-Hant)',
      origin: 'manual',
      isChinese: true,
    };
    const zhRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'zhVid000001',
          title: 'Design: Patterns / Part 1?',
        }),
        qualityHeight: 1080,
        subtitleTrack: zhTrack,
      }),
    });
    expect(zhRes.status).toBe(201);
    const zhJob = await readJson(zhRes, isJob);

    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };
    const enRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'enVid000002',
          title: 'Rust | Async Deep Dive',
        }),
        qualityHeight: 1080,
        subtitleTrack: enTrack,
      }),
    });
    expect(enRes.status).toBe(201);
    const enJob = await readJson(enRes, isJob);

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      const j1 = list.jobs.find((j) => j.id === zhJob.id);
      const j2 = list.jobs.find((j) => j.id === enJob.id);
      return j1?.status === 'completed' && j2?.status === 'completed';
    });

    const zhFolder = path.join(harness.defaultDownloadDir, 'Design Patterns Part 1 [zhVid000001]');
    const zhEntries = await fs.readdir(zhFolder);
    expect(zhEntries.sort()).toEqual(['Design Patterns Part 1.mkv', 'Design Patterns Part 1.srt']);
    const zhSrt = await fs.readFile(path.join(zhFolder, 'Design Patterns Part 1.srt'), 'utf8');
    expect(zhSrt).toBe('1\n00:00:01,000 --> 00:00:03,500\n繁體中文字幕\n');

    const enFolder = path.join(harness.defaultDownloadDir, 'Rust Async Deep Dive [enVid000002]');
    const enRootEntries = await fs.readdir(enFolder);
    expect(enRootEntries.sort()).toEqual(['Rust Async Deep Dive.ass', 'Rust Async Deep Dive.mp4', 'source']);
    const enSourceEntries = await fs.readdir(path.join(enFolder, 'source'));
    expect(enSourceEntries).toEqual(['Rust Async Deep Dive.en.srt']);
    const enSourceSrt = await fs.readFile(path.join(enFolder, 'source', 'Rust Async Deep Dive.en.srt'), 'utf8');
    expect(enSourceSrt).toBe('1\n00:00:02,000 --> 00:00:05,250\nHello world\n');

    expect(stub.requests.flatMap((req) => extractTargetCues(req.bodyJson).map((c) => c.text))).toEqual(['Hello world']);
    const translatedEn = (await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse)).jobs.find(
      (j) => j.id === enJob.id,
    );
    expect(translatedEn?.output.sourceSubtitlePath).toBe(path.join(enFolder, 'source', 'Rust Async Deep Dive.en.srt'));

    const openRes = await fetch(`${harness.baseUrl}/api/jobs/${zhJob.id}/open-folder`, {
      method: 'POST',
    });
    expect(openRes.status).toBe(200);
    expect(harness.hostCalls.openedFolders).toEqual([zhFolder]);

    const rerunRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({
          videoId: 'zhVid000001',
          title: 'Design: Patterns / Part 1?',
        }),
        qualityHeight: 720,
        subtitleTrack: null,
      }),
    });
    expect(rerunRes.status).toBe(201);
    const rerunJob = await readJson(rerunRes, isJob);

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      return list.jobs.find((j) => j.id === rerunJob.id)?.status === 'completed';
    });
    expect(attemptCount).toBe(3);

    const afterRerunEntries = await fs.readdir(zhFolder);
    expect(afterRerunEntries.filter((name) => name.endsWith('.mkv') || name.endsWith('.mp4'))).toHaveLength(1);
  });

  it('overwrites existing video container cleanly when re-running a video with a new container (.mkv -> .mp4)', async () => {
    let run = 0;
    const harness = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        download(_call, ctx) {
          run += 1;
          return {
            files: run === 1 ? { [ctx.outputPath('mkv')]: 'old-mkv' } : { [ctx.outputPath('mp4')]: 'new-mp4' },
          };
        },
      }),
    });
    harnesses.push(harness);

    const video = makeSourceVideo({ videoId: 'ovr00000001', title: 'Overwrite Test' });
    const r1 = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack: null }),
    });
    const j1 = await readJson(r1, isJob);
    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      return list.jobs.find((j) => j.id === j1.id)?.status === 'completed';
    });

    const r2 = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack: null }),
    });
    const j2 = await readJson(r2, isJob);
    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      return list.jobs.find((j) => j.id === j2.id)?.status === 'completed';
    });

    const folder = path.join(harness.defaultDownloadDir, 'Overwrite Test [ovr00000001]');
    const files = await fs.readdir(folder);
    expect(files).toEqual(['Overwrite Test.mp4']);
    expect(await fs.readFile(path.join(folder, 'Overwrite Test.mp4'), 'utf8')).toBe('new-mp4');
  });

  it('marks job as download_failed with readable error on yt-dlp failure and recovers interrupted in-flight jobs on server restart', async () => {
    const hangGate = createDeferred<void>();
    const hangStarted = createDeferred<void>();

    const harness = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        async download(call, ctx) {
          if (call.url?.includes('failVid0001')) {
            return { exitCode: 1, stderr: 'ERROR: HTTP Error 403: Forbidden' };
          }
          if (call.url?.includes('doneVid0002')) {
            return { files: { [ctx.outputPath('mp4')]: 'done-video' } };
          }
          hangStarted.resolve();
          await Promise.race([ctx.waitForAbort(), hangGate.promise]);
          return { exitCode: 1, stderr: 'terminated' };
        },
      }),
    });
    harnesses.push(harness);

    const failRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'failVid0001', title: 'Failing Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const failJob = await readJson(failRes, isJob);

    const doneRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'doneVid0002', title: 'Completed Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const doneJob = await readJson(doneRes, isJob);

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      const jFail = list.jobs.find((j) => j.id === failJob.id);
      const jDone = list.jobs.find((j) => j.id === doneJob.id);
      return jFail?.status === 'download_failed' && jDone?.status === 'completed';
    });

    const preRestartJobs = (await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse)).jobs;
    expect(preRestartJobs.find((j) => j.id === failJob.id)?.errorMessage).toContain('403');

    const inflightRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'hangVid0003', title: 'Inflight Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const inflightJob = await readJson(inflightRes, isJob);

    const queuedRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'waitVid0004', title: 'Queued Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    const queuedJob = await readJson(queuedRes, isJob);

    await hangStarted.promise;

    await harness.restart();

    const afterRestartRes = await fetch(`${harness.baseUrl}/api/jobs`);
    const afterRestart = await readJson(afterRestartRes, isJobsListResponse);

    expect(afterRestart.jobs).toHaveLength(4);
    expect(afterRestart.jobs.find((j) => j.id === doneJob.id)?.status).toBe('completed');
    expect(afterRestart.jobs.find((j) => j.id === failJob.id)?.status).toBe('download_failed');

    const recoveredInflight = required(
      afterRestart.jobs.find((j) => j.id === inflightJob.id),
      `job ${inflightJob.id}`,
    );
    const recoveredQueued = required(
      afterRestart.jobs.find((j) => j.id === queuedJob.id),
      `job ${queuedJob.id}`,
    );
    expect(recoveredInflight.status).toBe('download_failed');
    expect(recoveredInflight.errorMessage).toMatch(/重启.*中断/);
    expect(recoveredQueued.status).toBe('download_failed');
    expect(recoveredQueued.errorMessage).toMatch(/重启.*中断/);
  });

  it('retries with mkv on mp4 codec incompatibility, handles Simplified Chinese auto subtitles, recovers an interrupted translation on restart, and returns 404 for missing open-folder targets', async () => {
    const fakeYtDlp = createFakeYtDlp({
      download(call, ctx) {
        if (call.url?.includes('mkvRetry001')) {
          if (call.mergeOutputFormat === 'mp4/mkv') {
            return {
              exitCode: 1,
              stderr:
                'ERROR: Postprocessing: Could not write header for output file #0 (codec not currently supported in container)',
            };
          }
          return {
            files: {
              [ctx.outputPath('mkv')]: 'fallback-mkv-bytes',
              [ctx.outputPath('zh-Hans.vtt')]: 'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\n简体中文自动字幕\n',
            },
          };
        }
        return {
          files: {
            [ctx.outputPath('mp4')]: 'en-video-bytes',
            [ctx.outputPath('ja.srt')]: '1\n00:00:01,000 --> 00:00:03,000\nこんにちは\n',
          },
        };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    const deepSeekRequested = createDeferred<void>();
    const hangingDeepSeek = http.createServer((req) => {
      req.resume();
      req.on('end', () => deepSeekRequested.resolve());
    });
    rawServers.push(hangingDeepSeek);
    await listenOnFetchSafePort(hangingDeepSeek);
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-restart-recovery-test', baseUrl: `http://127.0.0.1:${boundPort(hangingDeepSeek)}` },
      }),
    });

    const zhAutoRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'mkvRetry001', title: 'Codec Fallback Demo' }),
        qualityHeight: 1080,
        subtitleTrack: {
          id: 'auto:zh-Hans',
          languageCode: 'zh-Hans',
          languageName: '简体中文 (zh-Hans)',
          origin: 'auto',
          isChinese: true,
        },
      }),
    });
    expect(zhAutoRes.status).toBe(201);
    const zhAutoJob = await readJson(zhAutoRes, isJob);

    const jaRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'jaTrans0002', title: 'Japanese Lesson' }),
        qualityHeight: 720,
        subtitleTrack: {
          id: 'manual:ja',
          languageCode: 'ja',
          languageName: '日语 (ja)',
          origin: 'manual',
          isChinese: false,
        },
      }),
    });
    expect(jaRes.status).toBe(201);
    const jaJob = await readJson(jaRes, isJob);

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      const j1 = list.jobs.find((j) => j.id === zhAutoJob.id);
      const j2 = list.jobs.find((j) => j.id === jaJob.id);
      return j1?.status === 'completed' && j2?.status === 'translating';
    });
    await deepSeekRequested.promise;

    const mkvCalls = fakeYtDlp.calls.filter((c) => c.url?.includes('mkvRetry001'));
    expect(mkvCalls.map((c) => c.mergeOutputFormat)).toEqual(['mp4/mkv', 'mkv']);
    expect(mkvCalls.map((c) => c.subtitles)).toEqual([
      { origin: 'auto', langs: 'zh-Hans', format: 'srt/vtt/best' },
      { origin: 'auto', langs: 'zh-Hans', format: 'srt/vtt/best' },
    ]);

    const zhAutoFolder = path.join(harness.defaultDownloadDir, 'Codec Fallback Demo [mkvRetry001]');
    expect((await fs.readdir(zhAutoFolder)).sort()).toEqual(['Codec Fallback Demo.mkv', 'Codec Fallback Demo.srt']);

    const missingOpenRes = await fetch(`${harness.baseUrl}/api/jobs/non-existent-id/open-folder`, {
      method: 'POST',
    });
    expect(missingOpenRes.status).toBe(404);

    await harness.restart();
    const afterList = (await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse)).jobs;
    const recoveredJa = required(
      afterList.find((j) => j.id === jaJob.id),
      `job ${jaJob.id}`,
    );
    expect(recoveredJa.status).toBe('translation_failed');
    expect(recoveredJa.errorMessage).toMatch(/重启.*中断/);
    expect(recoveredJa.output.videoFilePath).toMatch(/Japanese Lesson\.mp4$/);
    expect(recoveredJa.output.sourceSubtitlePath).toMatch(/Japanese Lesson\.ja\.srt$/);
  });
});
