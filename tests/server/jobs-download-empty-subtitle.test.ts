import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isJob } from '../../src/shared/payloadGuards.js';
import type { SubtitleTrack } from '../../src/shared/types.js';
import { makeDownloadSourceVideo as makeSourceVideo, waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson } from '../helpers/narrow.js';
import {
  connectSse,
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { extractTargetCues } from '../helpers/translationJobs.js';

const EMPTY_VTT = 'WEBVTT\n\nNOTE nothing to show\n';

const enTrack: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语 (en)',
  origin: 'manual',
  isChinese: false,
};

const zhTrack: SubtitleTrack = {
  id: 'manual:zh-Hans',
  languageCode: 'zh-Hans',
  languageName: '简体中文 (zh-Hans)',
  origin: 'manual',
  isChinese: true,
};

describe('Downloaded subtitle without usable cues', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    for (const stub of stubs.splice(0)) {
      await stub.close();
    }
  });

  async function createJob(harness: TestAppHarness, videoId: string, title: string, track: SubtitleTrack) {
    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video: makeSourceVideo({ videoId, title }), qualityHeight: 1080, subtitleTrack: track }),
    });
    expect(res.status).toBe(201);
    return readJson(res, isJob);
  }

  it.each([
    {
      track: enTrack,
      videoId: 'emptyEn0001',
      title: 'Empty English',
      goodSubtitle: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n',
    },
    {
      track: zhTrack,
      videoId: 'emptyZh0001',
      title: 'Empty Chinese',
      goodSubtitle: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n你好\n',
    },
  ])(
    'a $track.languageCode track that downloads empty fails the download, keeps the video, and can be retried',
    async ({ track, videoId, title, goodSubtitle }) => {
      let attempts = 0;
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
          download(_call, ctx) {
            attempts += 1;
            return {
              files: {
                [ctx.outputPath('mp4')]: `video-${attempts}`,
                [ctx.outputPath(`${track.languageCode}.vtt`)]: attempts === 1 ? EMPTY_VTT : goodSubtitle,
              },
            };
          },
        }),
      });
      harnesses.push(harness);
      await fetch(`${harness.baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseek: { apiKey: 'sk-empty-subtitle-test', baseUrl: stub.baseUrl } }),
      });
      const sse = connectSse(`${harness.baseUrl}/api/events`);
      await sse.ready;

      try {
        const job = await createJob(harness, videoId, title, track);
        const failed = await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'download_failed');

        const folder = path.join(harness.defaultDownloadDir, `${title} [${videoId}]`);
        const videoPath = path.join(folder, `${title}.mp4`);
        expect(failed.errorMessage).toBe(
          `所选字幕轨道（${track.languageCode}）内容为空或无法解析，请重试或更换字幕轨道。`,
        );
        expect(failed.output.videoFilePath).toBe(videoPath);
        expect(await fs.readdir(folder)).toEqual([`${title}.mp4`]);
        expect(await fs.readFile(videoPath, 'utf8')).toBe('video-1');
        expect(
          sse.events.some(
            (event) =>
              event.type === 'job_updated' &&
              event.job.id === job.id &&
              (event.job.status === 'queued_translation' || event.job.status === 'translating'),
          ),
        ).toBe(false);
        expect(stub.requests).toHaveLength(0);

        const retryRes = await fetch(`${harness.baseUrl}/api/jobs/${job.id}/retry-download`, { method: 'POST' });
        expect(retryRes.status).toBe(200);
        const done = await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');
        expect(attempts).toBe(2);
        expect(done.output.videoFilePath).toBe(videoPath);
        expect(await fs.readFile(videoPath, 'utf8')).toBe('video-2');
      } finally {
        sse.close();
      }
    },
  );
});
