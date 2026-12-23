import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig, DeepSeekConfig, SourceVideo } from '../../src/shared/types.js';
import { createJobs, type Jobs } from '../../src/server/jobs/index.js';
import { createSubtitleFontLoader } from '../../src/server/subtitleFontFiles.js';
import { createVideoFolders } from '../../src/server/videoFolder/index.js';
import type { YtDlp } from '../../src/server/ytDlp/index.js';
import { srt } from '../helpers/bilingualInput.js';
import { createFakeDeepSeek } from '../helpers/fakeDeepSeek.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createDeferred, makeEnglishTrack, waitForCondition } from '../helpers/lifecycleJobs.js';
import { required } from '../helpers/narrow.js';

const subtitleFonts = await createSubtitleFontLoader()();

function makeVideo(videoId = 'dQw4w9WgXcQ'): SourceVideo {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  return {
    videoId,
    canonicalUrl,
    originalUrl: canonicalUrl,
    strippedPlaylist: false,
    title: 'Seam Test Video',
    channel: 'Test Channel',
    thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    durationSeconds: 120,
    durationText: '02:00',
    qualities: [
      {
        height: 1080,
        label: '1080p',
        orientation: 'landscape',
        estimatedSizeBytes: 1024 * 1024,
        estimatedSizeText: '1.0 MB',
        fps: 30,
      },
    ],
    defaultQualityHeight: 1080,
    subtitleTracks: [makeEnglishTrack()],
    defaultSubtitleTrackId: makeEnglishTrack().id,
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

describe('Jobs module interface', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setup(
    options: {
      inspect?: YtDlp['inspect'];
      download?: YtDlp['download'];
      deepSeek?: ReturnType<typeof createFakeDeepSeek>;
    } = {},
  ) {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-jobs-module-'));
    const dataDir = path.join(tempRoot, 'data');
    const downloadRoot = path.join(tempRoot, 'downloads');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(downloadRoot, { recursive: true });

    const hostPlatform = createFakeHostPlatform('win32');
    const config = makeConfig(downloadRoot);
    const seenDeepSeekConfigs: DeepSeekConfig[] = [];
    const deepSeek = options.deepSeek ?? createFakeDeepSeek();

    const ytDlp: YtDlp = {
      inspect: options.inspect ?? (async () => makeVideo()),
      download:
        options.download ??
        (async (req) => {
          await fs.writeFile(path.join(req.outputDir, `${req.baseFileName}.mp4`), 'fake-video');
          await fs.writeFile(
            path.join(req.outputDir, `${req.baseFileName}.en.srt`),
            srt(['00:00:01,000', '00:00:03,000', 'Hello from seam test']),
          );
        }),
      testCookies: async () => ({
        ok: true,
        mode: 'none',
        message: 'ok',
        latencyMs: 1,
      }),
      pruneExpiredInspectionSnapshots: async () => {},
    };

    const jobs: Jobs = createJobs({
      dataDir,
      settingsStore: { getConfig: async () => config },
      hostPlatform,
      ytDlp,
      videoFolders: createVideoFolders({ host: hostPlatform, dataDir }),
      openFolder: async () => {},
      createDeepSeekPort: (dsConfig) => {
        seenDeepSeekConfigs.push(dsConfig);
        return deepSeek;
      },
      loadSubtitleFonts: async () => subtitleFonts,
    });
    await jobs.ensureLoaded();

    cleanups.push(async () => {
      await jobs.shutdown();
      await fs.rm(tempRoot, { recursive: true, force: true });
    });

    return { jobs, deepSeek, seenDeepSeekConfigs, downloadRoot };
  }

  it('runs inspect, download and translation end-to-end through the injected DeepSeekPort seam', async () => {
    const { jobs, deepSeek, seenDeepSeekConfigs } = await setup();

    const created = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    await waitForCondition(async () => (await jobs.getJob(created.id))?.status === 'inspected');

    await jobs.startDownload(created.id, {
      qualityHeight: 1080,
      subtitleTrackId: makeEnglishTrack().id,
    });

    await waitForCondition(async () => (await jobs.getJob(created.id))?.status === 'completed');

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
      inspect: async (_url, opts) => {
        inspectCalls += 1;
        if (inspectCalls === 1) {
          firstStarted.resolve();
          await new Promise<void>((resolve) => {
            opts?.signal?.addEventListener(
              'abort',
              () => {
                firstAborted.resolve();
                resolve();
              },
              { once: true },
            );
          });
          await releaseFirst.promise;
          throw new Error('aborted');
        }
        return makeVideo();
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

  it('prevents translation from starting when a job is cancelled during download settlement', async () => {
    const downloadStarted = createDeferred<void>();
    const releaseDownload = createDeferred<void>();
    const deepSeek = createFakeDeepSeek();

    const { jobs } = await setup({
      deepSeek,
      download: async (req) => {
        downloadStarted.resolve();
        await releaseDownload.promise;
        await fs.writeFile(path.join(req.outputDir, `${req.baseFileName}.mp4`), 'fake-video');
        await fs.writeFile(
          path.join(req.outputDir, `${req.baseFileName}.en.srt`),
          srt(['00:00:01,000', '00:00:03,000', 'Should not translate']),
        );
      },
    });

    const created = await jobs.createJob({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    await waitForCondition(async () => (await jobs.getJob(created.id))?.status === 'inspected');

    await jobs.startDownload(created.id, {
      qualityHeight: 1080,
      subtitleTrackId: makeEnglishTrack().id,
    });
    await downloadStarted.promise;

    const cancelling = jobs.cancelJob(created.id);
    releaseDownload.resolve();
    const cancelResult = await cancelling;

    expect(cancelResult.kind).toBe('cancelled');
    if (cancelResult.kind === 'cancelled') {
      expect(cancelResult.job.status).toBe('cancelled');
    }
    expect(deepSeek.calls).toHaveLength(0);
    expect(deepSeek.preAnalysisCalls).toHaveLength(0);
  });
});
