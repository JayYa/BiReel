import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isApiErrorResponse, isJob } from '../../src/shared/payloadGuards.js';
import type { Job } from '../../src/shared/types.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { failFsCallFor } from '../helpers/fsFailure.js';
import {
  createDeferred,
  extractTargetCues,
  makeEnglishTrack,
  makeSourceVideo,
  trackLifecycleResources,
  waitForCondition,
  answerPreAnalysis,
} from '../helpers/lifecycleJobs.js';
import { readJson, required } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';
import { connectSse, createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const MISSING_KEY = '尚未配置 DeepSeek API Key，无法翻译非中文字幕。请先前往「设置」页填写并保存 DeepSeek API Key。';
const MISSING_SOURCE_SUBTITLE = '未找到本地原始字幕（Source Subtitle）文件，请点击「重试下载」重新获取视频与字幕。';
const BLOCKER_VIDEO_ID = 'blockVid001';

describe('Translation Stage begin', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function startTranslatingApp() {
    const blockerReachedDeepSeek = createDeferred<void>();
    const releaseBlocker = createDeferred<void>();
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on(
        'end',
        () =>
          void (async () => {
            if (answerPreAnalysis(Buffer.concat(chunks).toString('utf8'), res)) return;
            const targetCues = extractTargetCues(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            if (targetCues.some((cue) => cue.text.includes(BLOCKER_VIDEO_ID))) {
              blockerReachedDeepSeek.resolve();
              await releaseBlocker.promise;
            }
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: JSON.stringify({
                        translations: targetCues.map((cue) => ({ index: cue.index, text: `中:${cue.text}` })),
                      }),
                    },
                  },
                ],
              }),
            );
          })(),
      );
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);

    const fakeYtDlp = createFakeYtDlp({
      download: (call, ctx) => ({
        files: {
          [ctx.outputPath('mp4')]: 'video-bytes',
          [ctx.outputPath('en.srt')]: [
            '1',
            '00:00:01,000 --> 00:00:03,000',
            `First line of ${call.url ?? ''}`,
            '',
            '2',
            '00:00:05,000 --> 00:00:07,000',
            'Second line.',
            '',
          ].join('\n'),
        },
      }),
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    await putSettings(harness, { apiKey: 'sk-begin', baseUrl: `http://127.0.0.1:${boundPort(server)}` });
    return { harness, blockerReachedDeepSeek, releaseBlocker };
  }

  async function putSettings(
    harness: TestAppHarness,
    deepseek: { apiKey: string; baseUrl?: string; clearApiKey?: boolean },
  ) {
    const res = await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek }),
    });
    expect(res.status).toBe(200);
  }

  async function createTranslationJob(harness: TestAppHarness, videoId: string): Promise<Job> {
    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video: makeSourceVideo({ videoId, title: `Video ${videoId}` }),
        qualityHeight: 1080,
        subtitleTrack: makeEnglishTrack(),
      }),
    });
    expect(res.status).toBe(201);
    return readJson(res, isJob);
  }

  async function queueBehindBlockedTranslation(videoId: string) {
    const app = await startTranslatingApp();
    const blocker = await createTranslationJob(app.harness, BLOCKER_VIDEO_ID);
    await app.blockerReachedDeepSeek.promise;
    const created = await createTranslationJob(app.harness, videoId);
    const queued = await waitForJob(app.harness.baseUrl, created.id, (job) => job.status === 'queued_translation');
    await app.harness.app.jobLedger.flush();
    return { ...app, blocker, queued };
  }

  it('a queued Job fails with the missing-key prompt when the DeepSeek API Key is cleared before it begins', async () => {
    const { harness, releaseBlocker, blocker, queued } = await queueBehindBlockedTranslation('keyGone0001');

    await putSettings(harness, { apiKey: '', clearApiKey: true });
    releaseBlocker.resolve();

    const failed = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'translation_failed');
    expect(failed.errorMessage).toBe(MISSING_KEY);
    await waitForJob(harness.baseUrl, blocker.id, (job) => job.status === 'completed');
  });

  it('reports a run that throws past its own failure handling and keeps the queue moving', async () => {
    const { harness, releaseBlocker, queued } = await queueBehindBlockedTranslation('ledgFail001');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    failFsCallFor('rename', path.join(harness.dataDir, 'jobs.json'), 'EACCES');
    releaseBlocker.resolve();

    await waitForCondition(() => consoleError.mock.calls.some((args) => args.join(' ').includes(queued.id)));
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining(queued.id),
      expect.objectContaining({ code: 'EACCES' }),
    );
    vi.restoreAllMocks();

    const next = await createTranslationJob(harness, 'afterFail01');
    const completed = await waitForJob(harness.baseUrl, next.id, (job) => job.status === 'completed');
    expect(completed.errorMessage).toBeNull();
  });

  it('streams translating first, then the preAnalyzing phase, then 0/N translating progress, then completion', async () => {
    const { harness, releaseBlocker } = await startTranslatingApp();
    releaseBlocker.resolve();
    const sse = connectSse(`${harness.baseUrl}/api/events`);
    try {
      await sse.ready;
      const created = await createTranslationJob(harness, 'sseOrder001');
      await waitForJob(harness.baseUrl, created.id, (job) => job.status === 'completed');
      await waitForCondition(() =>
        sse.events.some((ev) => ev.type === 'job_updated' && ev.job.id === created.id && ev.job.status === 'completed'),
      );

      const states = sse.events.flatMap((ev) =>
        ev.type === 'job_updated' &&
        ev.job.id === created.id &&
        (ev.job.status === 'translating' || ev.job.status === 'completed')
          ? [`${ev.job.status} ${JSON.stringify(ev.job.translationProgress)}`]
          : [],
      );
      expect(states).toEqual([
        'translating null',
        'translating {"phase":"preAnalyzing","completedCues":0,"totalCues":2}',
        'translating {"phase":"translating","completedCues":0,"totalCues":2}',
        'translating {"phase":"translating","completedCues":2,"totalCues":2}',
        'completed {"phase":"translating","completedCues":2,"totalCues":2}',
      ]);
    } finally {
      sse.close();
    }
  });

  it('reports one missing Source Subtitle message whether it is found on retry, at begin, or on read', async () => {
    const { harness, releaseBlocker, queued } = await queueBehindBlockedTranslation('srcGone0001');
    const second = await createTranslationJob(harness, 'srcRead0001');
    const secondQueued = await waitForJob(harness.baseUrl, second.id, (job) => job.status === 'queued_translation');

    await fs.rm(required(queued.output.sourceSubtitlePath, 'sourceSubtitlePath'));
    failFsCallFor('readFile', required(secondQueued.output.sourceSubtitlePath, 'sourceSubtitlePath'), 'ENOENT');
    releaseBlocker.resolve();

    const failedAtBegin = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'translation_failed');
    expect(failedAtBegin.errorMessage).toBe(MISSING_SOURCE_SUBTITLE);
    const failedOnRead = await waitForJob(harness.baseUrl, second.id, (job) => job.status === 'translation_failed');
    expect(failedOnRead.errorMessage).toBe(MISSING_SOURCE_SUBTITLE);

    const retry = await fetch(`${harness.baseUrl}/api/jobs/${queued.id}/retry-translation`, { method: 'POST' });
    expect(retry.status).toBe(400);
    expect((await readJson(retry, isApiErrorResponse)).error).toBe(MISSING_SOURCE_SUBTITLE);
  });

  it('fails translation with the parse reason when the Source Subtitle has no usable cues', async () => {
    const { harness, releaseBlocker, queued } = await queueBehindBlockedTranslation('noCues00001');

    await fs.writeFile(required(queued.output.sourceSubtitlePath, 'sourceSubtitlePath'), 'not a subtitle\n', 'utf8');
    releaseBlocker.resolve();

    const failed = await waitForJob(harness.baseUrl, queued.id, (job) => job.status === 'translation_failed');
    expect(failed.errorMessage).toBe('字幕文件内容为空或格式无法解析，无法进入翻译流程。');
    expect(failed.translationProgress).toBeNull();
  });
});
