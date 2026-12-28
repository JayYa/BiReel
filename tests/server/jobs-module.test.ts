import { ToolExecutionGate } from '../../src/server/toolExecutionGate.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig, DeepSeekConfig } from '../../src/shared/types.js';
import type { HostPlatform } from '../../src/server/hostPlatform.js';
import { createJobs, type Jobs } from '../../src/server/jobs/index.js';
import { createSubtitleFontLoader } from '../../src/server/subtitleFontFiles.js';
import { createVideoFolders } from '../../src/server/videoFolder/index.js';
import { createYtDlp } from '../../src/server/ytDlp/index.js';
import { srt } from '../helpers/bilingualInput.js';
import { createFakeDeepSeek, translationsReply } from '../helpers/fakeDeepSeek.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp, type FakeYtDlpHandlers } from '../helpers/fakeYtDlp.js';
import { createDeferred, waitForCondition } from '../helpers/lifecycleJobs.js';
import { required } from '../helpers/narrow.js';

const subtitleFonts = await createSubtitleFontLoader()();

function ytDlpVideoJson(videoId = 'dQw4w9WgXcQ', title = 'Seam Test Video') {
  return {
    id: videoId,
    title,
    channel: 'Test Channel',
    duration: 120,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    formats: [
      {
        format_id: '137',
        ext: 'mp4',
        vcodec: 'avc1',
        acodec: 'none',
        width: 1920,
        height: 1080,
        fps: 30,
        filesize: 1024 * 1024,
      },
      { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a', filesize: 128 * 1024 },
    ],
    subtitles: { en: [{ ext: 'vtt', name: 'English' }] },
    automatic_captions: {},
  };
}

function makeConfig(defaultDownloadDir: string): AppConfig {
  return {
    version: 1,
    defaultDownloadDir,
    cookieSource: { mode: 'none' },
    cookieMigrationNotice: false,
    deepseek: {
      apiKey: 'sk-jobs-seam',
      baseUrl: 'https://api.deepseek.example/v1',
      model: 'deepseek-chat',
    },
    binaries: { ytDlpPath: '', ffmpegPath: '' },
  };
}

describe('Jobs module', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setup(
    options: {
      ytDlpHandlers?: FakeYtDlpHandlers;
      deepSeek?: ReturnType<typeof createFakeDeepSeek>;
    } = {},
  ) {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-jobs-module-'));
    const dataDir = path.join(tempRoot, 'data');
    const downloadRoot = path.join(tempRoot, 'downloads');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(downloadRoot, { recursive: true });

    const fakeYtDlp = createFakeYtDlp({
      inspect: (call) => {
        const match = call.url?.match(/v=([A-Za-z0-9_-]{11})/);
        const videoId = match?.[1] ?? 'dQw4w9WgXcQ';
        return { json: ytDlpVideoJson(videoId, `Video ${videoId}`) };
      },
      ...options.ytDlpHandlers,
    });

    const baseHost = createFakeHostPlatform('linux');
    const hostPlatform: HostPlatform = { ...baseHost, commands: fakeYtDlp.wrap(baseHost.commands) };
    const config = makeConfig(downloadRoot);
    const seenDeepSeekConfigs: DeepSeekConfig[] = [];
    const deepSeek = options.deepSeek ?? createFakeDeepSeek();

    const ytDlp = createYtDlp({
      dataDir,
      hostPlatform,
      readSettings: async () => ({
        cookieSource: config.cookieSource,
        syncedCookiesFile: null,
        ytDlpPath: '',
        ffmpegPath: '',
      }),
    });

    const jobs: Jobs = createJobs({
      dataDir,
      settingsStore: { getConfig: async () => config },
      hostPlatform,
      ytDlp,
      videoFolders: createVideoFolders({ host: hostPlatform, dataDir }),
      openFolder: async () => {},
      toolGate: new ToolExecutionGate(),
      createDeepSeekPort: (dsConfig) => {
        seenDeepSeekConfigs.push(dsConfig);
        return deepSeek;
      },
      loadSubtitleFonts: async () => subtitleFonts,
    });
    await jobs.ensureLoaded();

    cleanups.push(async () => {
      await jobs.shutdown();
      await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    return { jobs, deepSeek, seenDeepSeekConfigs };
  }

  it.each([
    null,
    {},
    { revision: -1 },
    { revision: 1.5 },
    { revision: '1' },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects invalid export revisions before looking up the Job (%j)', async (input) => {
    const { jobs } = await setup();
    await expect(jobs.exportJob('missing', input)).rejects.toMatchObject({ code: 'JOB_VALIDATION_ERROR' });
  });

  it('completes inspection and download without clearing an Exported Video again at translation handoff', async () => {
    const downloading = createDeferred();
    const resume = createDeferred();
    const { jobs, deepSeek, seenDeepSeekConfigs } = await setup({
      ytDlpHandlers: {
        download: async (_call, ctx) => {
          downloading.resolve();
          await resume.promise;
          return {
            files: {
              [ctx.outputPath('mp4')]: 'fake-video',
              [ctx.outputPath('en.srt')]: srt(['00:00:01,000', '00:00:03,000', 'Hello from seam test']),
            },
          };
        },
      },
    });

    const created = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    await waitForCondition(async () => (await jobs.getJob(created.id))?.status === 'inspected');

    const inspected = required(await jobs.getJob(created.id), 'inspected job');
    const englishTrack = required(inspected.sourceVideo?.subtitleTracks[0], 'english track');

    await jobs.startDownload(created.id, {
      qualityHeight: 1080,
      subtitleTrackId: englishTrack.id,
    });

    await downloading.promise;
    const { videoFolder, baseFileName } = required(await jobs.getJob(created.id)).output;
    const exported = path.join(videoFolder, baseFileName + '.export.mp4');
    try {
      await fs.writeFile(exported, 'created after download began');
    } finally {
      resume.resolve();
    }
    await waitForCondition(async () => (await jobs.getJob(created.id))?.status === 'completed');
    expect(await fs.readFile(exported, 'utf8')).toBe('created after download began');

    const completed = required(await jobs.getJob(created.id), 'completed job');
    expect(seenDeepSeekConfigs).toEqual([
      {
        apiKey: 'sk-jobs-seam',
        baseUrl: 'https://api.deepseek.example/v1',
        model: 'deepseek-chat',
      },
    ]);
    expect(deepSeek.calls).toHaveLength(1);
    const bilingualPath = required(completed.output.bilingualSubtitlePath, 'bilingual subtitle path');
    const assContent = await fs.readFile(bilingualPath, 'utf8');
    expect(assContent).toContain('中文 1');
    expect(assContent).toContain('Hello from seam test');
  });

  it('aborts an active inspection on cancel and allows a fresh submission while stopping', async () => {
    const firstStarted = createDeferred<void>();
    const firstAborted = createDeferred<void>();
    const releaseFirst = createDeferred<void>();
    let inspectCalls = 0;

    const { jobs } = await setup({
      ytDlpHandlers: {
        inspect: async (_call, ctx) => {
          inspectCalls += 1;
          if (inspectCalls === 1) {
            firstStarted.resolve();
            await ctx.waitForAbort();
            firstAborted.resolve();
            await releaseFirst.promise;
            return { exitCode: 1, stderr: 'aborted' };
          }
          return { json: ytDlpVideoJson() };
        },
      },
    });

    const first = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    await firstStarted.promise;

    const cancelling = jobs.cancelJob(first.id);
    try {
      await firstAborted.promise;
      const second = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
      expect(second.id).not.toBe(first.id);

      releaseFirst.resolve();
      await expect(cancelling).resolves.toEqual({ kind: 'removed' });
      await expect(jobs.getJob(first.id)).resolves.toBeNull();

      await waitForCondition(async () => (await jobs.getJob(second.id))?.status === 'inspected');
    } finally {
      releaseFirst.resolve();
    }
  });

  it('cancels a job queued for translation without running translation for it', async () => {
    const firstTranslationStarted = createDeferred<void>();
    const releaseFirstTranslation = createDeferred<void>();
    const deepSeek = createFakeDeepSeek(async (call) => {
      if (deepSeek.calls.length === 1) {
        firstTranslationStarted.resolve();
        await releaseFirstTranslation.promise;
      }
      return translationsReply(call.targetCues);
    });

    const { jobs } = await setup({
      deepSeek,
      ytDlpHandlers: {
        download: (call, ctx) => ({
          files: {
            [ctx.outputPath('mp4')]: 'fake-video',
            [ctx.outputPath('en.srt')]: srt(['00:00:01,000', '00:00:03,000', `Cue for ${call.url ?? 'unknown'}`]),
          },
        }),
      },
    });

    try {
      const first = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' });
      const second = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' });
      await waitForCondition(
        async () =>
          (await jobs.getJob(first.id))?.status === 'inspected' &&
          (await jobs.getJob(second.id))?.status === 'inspected',
      );

      const firstTrack = required((await jobs.getJob(first.id))?.sourceVideo?.subtitleTracks[0], 'first track');
      const secondTrack = required((await jobs.getJob(second.id))?.sourceVideo?.subtitleTracks[0], 'second track');

      await jobs.startDownload(first.id, { qualityHeight: 1080, subtitleTrackId: firstTrack.id });
      await firstTranslationStarted.promise;

      await jobs.startDownload(second.id, { qualityHeight: 1080, subtitleTrackId: secondTrack.id });
      await waitForCondition(async () => (await jobs.getJob(second.id))?.status === 'queued_translation');

      const cancelResult = await jobs.cancelJob(second.id);
      expect(cancelResult.kind).toBe('cancelled');
      if (cancelResult.kind === 'cancelled') {
        expect(cancelResult.job.status).toBe('cancelled');
      }

      releaseFirstTranslation.resolve();
      await waitForCondition(async () => (await jobs.getJob(first.id))?.status === 'completed');
      await jobs.flush();

      expect(deepSeek.calls).toHaveLength(1);
      expect((await jobs.getJob(second.id))?.status).toBe('cancelled');
    } finally {
      releaseFirstTranslation.resolve();
    }
  });
});
