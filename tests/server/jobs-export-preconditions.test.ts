import { expect, it } from 'vitest';
import { unlinkSync } from 'node:fs';
import { createTestApp } from '../helpers/testEnv.js';
import { bilingualJob, videoOnlyJob } from '../helpers/fakeFfmpeg.js';
import { binaryNotFound } from '../helpers/fakeManagedBinaries.js';
import { isApiErrorResponse, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { readJson, required } from '../helpers/narrow.js';

it.each([
  ['video', /源视频.*重新下载/],
  ['ass', /双语字幕.*重新翻译/],
  ['srt', /中文字幕.*重新下载/],
  ['retry', /libass/],
  ['binary', /安装.*ffmpeg/],
] as const)('rejects export before enqueue for missing %s', async (missing, message) => {
  const app = await createTestApp({
    binaries: {
      filters: async () => ' ... subtitles V->V',
      ...(missing === 'binary' ? { ffmpeg: binaryNotFound } : {}),
    },
    jobs: ({ defaultDownloadDir: dir }) => {
      const job = missing === 'binary' || missing === 'video' ? videoOnlyJob(dir) : bilingualJob(dir);
      if (missing === 'video') unlinkSync(required(job.output.videoFilePath));
      if (missing === 'ass') unlinkSync(required(job.output.bilingualSubtitlePath));
      if (missing === 'srt') {
        job.subtitleTrack = {
          ...required(job.subtitleTrack),
          id: 'manual:zh',
          languageCode: 'zh',
          languageName: '中文',
          isChinese: true,
        };
        job.output.chineseSubtitlePath = required(job.output.videoFilePath).replace(/\.mp4$/, '.srt');
        job.output.bilingualSubtitlePath = null;
      }
      if (missing === 'retry') job.status = 'export_failed';
      return [job];
    },
  });
  try {
    const list = async () =>
      required((await readJson(await fetch(app.baseUrl + '/api/jobs'), isJobsListResponse)).jobs[0]);
    const before = await list();
    const response = await fetch(app.baseUrl + '/api/jobs/' + before.id + '/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: before.revision }),
    });
    expect(response.status).toBe(400);
    expect((await readJson(response, isApiErrorResponse)).error).toMatch(message);
    expect(await list()).toEqual(before);
  } finally {
    await app.cleanup();
  }
});
