import fs from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { Job, SubtitleTrack } from '../../src/shared/types.js';
import { isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson } from '../helpers/narrow.js';
import { makeDownloadSourceVideo } from '../helpers/downloadJobs.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { extractOutputBase, waitForCondition } from '../helpers/translationJobs.js';

const zhTrack: SubtitleTrack = {
  id: 'manual:zh-Hans',
  languageCode: 'zh-Hans',
  languageName: '简体中文 (zh-Hans)',
  origin: 'manual',
  isChinese: true,
};

const enTrack: SubtitleTrack = {
  id: 'manual:en',
  languageCode: 'en',
  languageName: '英语 (en)',
  origin: 'manual',
  isChinese: false,
};

describe('Video Folder contents across Subtitle Track re-runs', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (stubs.length > 0) {
      await stubs.pop()?.close();
    }
  });

  it('keeps only the subtitle that matches the latest Subtitle Track at the folder root', async () => {
    const stub = await createDeepSeekStubServer(() => ({
      status: 200,
      body: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({ translations: [{ index: 1, text: '你好世界' }] }),
            },
          },
        ],
      },
    }));
    stubs.push(stub);

    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        const subLangIdx = call.argv.indexOf('--sub-langs');
        const lang = subLangIdx !== -1 ? call.argv[subLangIdx + 1] : null;
        if (lang === 'zh-Hans') {
          await fs.writeFile(`${outputBase}.zh-Hans.srt`, '1\n00:00:01,000 --> 00:00:03,000\n原始中文\n', 'utf8');
        } else if (lang === 'en') {
          await fs.writeFile(`${outputBase}.en.srt`, '1\n00:00:01,000 --> 00:00:03,000\nHello world\n', 'utf8');
        }
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const app = await createTestApp({ fakeYtDlp });
    harnesses.push(app);

    await fetch(`${app.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-rerun-clean', baseUrl: stub.baseUrl } }),
    });

    const video = makeDownloadSourceVideo({ videoId: 'rerunSub001', title: 'Mode Switch Video' });

    const submitAndWait = async (subtitleTrack: SubtitleTrack | null): Promise<Job> => {
      const res = await fetch(`${app.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack }),
      });
      expect(res.status).toBe(201);
      const created = await readJson(res, isJob);
      await waitForCondition(async () => {
        const list = await readJson(await fetch(`${app.baseUrl}/api/jobs`), isJobsListResponse);
        return list.jobs.find((j) => j.id === created.id)?.status === 'completed';
      });
      return created;
    };

    const first = await submitAndWait(zhTrack);
    const folder = first.output.videoFolder;
    expect((await fs.readdir(folder)).sort()).toEqual(['Mode Switch Video.mp4', 'Mode Switch Video.srt']);

    await submitAndWait(enTrack);
    expect((await fs.readdir(folder)).sort()).toEqual(['Mode Switch Video.ass', 'Mode Switch Video.mp4', 'source']);

    await submitAndWait(zhTrack);
    expect((await fs.readdir(folder)).filter((f) => f !== 'source').sort()).toEqual([
      'Mode Switch Video.mp4',
      'Mode Switch Video.srt',
    ]);

    await submitAndWait(null);
    expect((await fs.readdir(folder)).filter((f) => f !== 'source').sort()).toEqual(['Mode Switch Video.mp4']);
  });
});
