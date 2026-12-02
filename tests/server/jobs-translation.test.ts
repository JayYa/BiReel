import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isApiErrorResponse, isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { SubtitleTrack } from '../../src/shared/types.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson, required } from '../helpers/narrow.js';
import {
  connectSse,
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import {
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  makeSourceVideo,
  waitForCondition,
} from '../helpers/translationJobs.js';

describe('DeepSeek bilingual subtitle translation pipeline & .ass generation (integration)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0).reverse()) {
      await harness.cleanup();
    }
    for (const stub of stubs.splice(0).reverse()) {
      await stub.close();
    }
    for (const srv of rawServers.splice(0).reverse()) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('rejects non-Chinese subtitle job submission when DeepSeek API Key is missing, while allowing Chinese & no-subtitle jobs with zero DeepSeek requests', async () => {
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        const urlArg = call.url ?? '';
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        if (urlArg.includes('zhOnly00001')) {
          await fs.writeFile(
            `${outputBase}.zh-Hans.vtt`,
            'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n中文字幕原文\n',
            'utf8',
          );
        }
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { baseUrl: stub.baseUrl } }),
    });

    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };

    const rejectedRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'blocked0001', title: 'Blocked Video' }),
        qualityHeight: 1080,
        subtitleTrack: enTrack,
      }),
    });
    expect(rejectedRes.status).toBe(400);
    const errBody = await readJson(rejectedRes, isApiErrorResponse);
    expect(errBody.code).toBe('MISSING_DEEPSEEK_API_KEY');
    expect(errBody.error).toContain('DeepSeek API Key');
    expect(errBody.error).toContain('设置');
    expect(fakeYtDlp.calls).toHaveLength(0);

    const zhRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'zhOnly00001', title: 'Chinese Only Video' }),
        qualityHeight: 1080,
        subtitleTrack: {
          id: 'manual:zh-Hans',
          languageCode: 'zh-Hans',
          languageName: '简体中文 (zh-Hans)',
          origin: 'manual',
          isChinese: true,
        },
      }),
    });
    expect(zhRes.status).toBe(201);
    const zhJob = await readJson(zhRes, isJob);

    const noSubRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'noSub000002', title: 'No Subtitle Video' }),
        qualityHeight: 1080,
        subtitleTrack: null,
      }),
    });
    expect(noSubRes.status).toBe(201);
    const noSubJob = await readJson(noSubRes, isJob);

    await waitForCondition(async () => {
      const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
      return (
        list.jobs.find((j) => j.id === zhJob.id)?.status === 'completed' &&
        list.jobs.find((j) => j.id === noSubJob.id)?.status === 'completed'
      );
    });

    expect(stub.requests).toHaveLength(0);
  });

  it('translates auto-origin subtitle end-to-end with deepseek-flash + thinking disabled, streams SSE translation progress, writes matching .ass ONLY at root, and keeps source/*.srt intact', async () => {
    const stub = await createDeepSeekStubServer((req) => {
      const targetCues = extractTargetCues(req.bodyJson);
      return {
        status: 200,
        body: {
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  translations: targetCues.map((c) => ({
                    index: c.index,
                    text: `译文[${c.index}]：${c.text}`,
                  })),
                }),
              },
            },
          ],
        },
      };
    });
    stubs.push(stub);

    const rollingVtt = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:01.500',
      'Hello everyone welcome to',
      '',
      '00:00:01.490 --> 00:00:01.500',
      'Hello everyone welcome to',
      '',
      '00:00:01.500 --> 00:00:03.200',
      'Hello everyone welcome to',
      'the {BiReel} demo.',
      '',
      '00:00:04.500 --> 00:00:06.800',
      'Second sentence after pause.',
      '',
    ].join('\n');

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'mp4-video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.en.vtt`, rollingVtt, 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);

    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: {
          apiKey: 'sk-valid-key',
          baseUrl: stub.baseUrl,
        },
      }),
    });

    const sse = connectSse(`${harness.baseUrl}/api/events`);
    await sse.ready;

    try {
      const res = await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({
            videoId: 'autoEn00001',
            title: 'Auto: Subtitles <Test>?',
          }),
          qualityHeight: 1080,
          subtitleTrack: {
            id: 'auto:en',
            languageCode: 'en',
            languageName: '英语 (en)',
            origin: 'auto',
            isChinese: false,
          },
        }),
      });
      expect(res.status).toBe(201);
      const created = await readJson(res, isJob);

      await waitForCondition(async () => {
        const list = await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse);
        return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
      });

      const finalJobs = (await readJson(await fetch(`${harness.baseUrl}/api/jobs`), isJobsListResponse)).jobs;
      const doneJob = required(
        finalJobs.find((j) => j.id === created.id),
        `job ${created.id}`,
      );

      expect(stub.requests).toHaveLength(1);
      expect(stub.requests[0]?.url).toBe('/chat/completions');
      expect(stub.requests[0]?.headers.authorization).toBe('Bearer sk-valid-key');
      expect(stub.requests[0]?.bodyJson).toMatchObject({
        model: 'deepseek-flash',
        thinking: { type: 'disabled' },
      });

      const videoFolder = path.join(harness.defaultDownloadDir, 'Auto Subtitles Test [autoEn00001]');
      const rootEntries = (await fs.readdir(videoFolder)).sort();
      expect(rootEntries).toEqual(['Auto Subtitles Test.ass', 'Auto Subtitles Test.mp4', 'source']);
      const sourceEntries = await fs.readdir(path.join(videoFolder, 'source'));
      expect(sourceEntries).toEqual(['Auto Subtitles Test.en.srt']);

      expect(doneJob.output.bilingualSubtitlePath).toBe(path.join(videoFolder, 'Auto Subtitles Test.ass'));
      expect(doneJob.output.sourceSubtitlePath).toBe(path.join(videoFolder, 'source', 'Auto Subtitles Test.en.srt'));
      expect(doneJob.translationProgress).toEqual({ completedCues: 2, totalCues: 2 });

      const assContent = await fs.readFile(path.join(videoFolder, 'Auto Subtitles Test.ass'), 'utf8');
      expect(assContent).toContain('[V4+ Styles]');
      const dialogues = assContent.split('\n').filter((l) => l.startsWith('Dialogue:'));
      expect(dialogues).toHaveLength(2);
      expect(dialogues[0]).toContain(
        '译文[1]：Hello everyone welcome to the ｛BiReel｝ demo.\\N{\\rSourceSub}Hello everyone welcome to the ｛BiReel｝ demo.',
      );
      expect(dialogues[1]).toContain(
        '译文[2]：Second sentence after pause.\\N{\\rSourceSub}Second sentence after pause.',
      );

      await waitForCondition(() =>
        sse.events.some(
          (ev) =>
            ev.type === 'job_updated' &&
            ev.job.id === created.id &&
            ev.job.status === 'completed' &&
            ev.job.translationProgress?.completedCues === 2,
        ),
      );
      expect(
        sse.events.some(
          (ev) =>
            ev.type === 'job_updated' &&
            ev.job.id === created.id &&
            ev.job.status === 'translating' &&
            ev.job.translationProgress?.totalCues === 2,
        ),
      ).toBe(true);
    } finally {
      sse.close();
    }
  });

  it('fails translation with the same missing-key prompt as job creation when the DeepSeek API Key is removed before translation starts', async () => {
    const downloadGate = createDeferred<void>();
    const downloadStarted = createDeferred<void>();
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        downloadStarted.resolve();
        await downloadGate.promise;
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nHello\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    const putKey = (apiKey: string) =>
      fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { apiKey } }),
      });
    await putKey('sk-removed-later');

    const enTrack: SubtitleTrack = {
      id: 'manual:en',
      languageCode: 'en',
      languageName: '英语 (en)',
      origin: 'manual',
      isChinese: false,
    };
    const job = await readJson(
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'keyGone0001', title: 'Key Gone' }),
          qualityHeight: 720,
          subtitleTrack: enTrack,
        }),
      }),
      isJob,
    );

    try {
      await downloadStarted.promise;
      await putKey('');
    } finally {
      downloadGate.resolve();
    }

    const failed = await waitForJob(harness.baseUrl, job.id, (current) => current.status === 'translation_failed');

    const createRes = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId: 'keyGone0002', title: 'Key Gone 2' }),
        qualityHeight: 720,
        subtitleTrack: enTrack,
      }),
    });
    const createErr = await readJson(createRes, isApiErrorResponse);
    expect(failed.errorMessage).toBe(createErr.error);
  });
  it('fails the translation Job without retrying and points to the Settings page when DeepSeek rejects the API Key', async () => {
    const stub = await createDeepSeekStubServer(() => ({ status: 401, body: { error: { message: 'Invalid key' } } }));
    stubs.push(stub);
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nHello\n', 'utf8');
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp, translationOptions: { maxBatchRetries: 3 } });
    harnesses.push(harness);
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-wrong', baseUrl: stub.baseUrl } }),
    });

    const job = await readJson(
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'badKey00001', title: 'Bad Key' }),
          qualityHeight: 720,
          subtitleTrack: {
            id: 'manual:en',
            languageCode: 'en',
            languageName: '英语 (en)',
            origin: 'manual',
            isChinese: false,
          },
        }),
      }),
      isJob,
    );

    const failed = await waitForJob(harness.baseUrl, job.id, (current) => current.status === 'translation_failed');
    expect(failed.errorMessage).toContain(
      'DeepSeek 认证失败（HTTP 401）：请前往「设置」页检查 DeepSeek API Key 是否正确',
    );
    expect(stub.requests).toHaveLength(1);
  });
});
