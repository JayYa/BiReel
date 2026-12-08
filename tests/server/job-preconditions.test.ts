import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createJobs, type Jobs } from '../../src/server/jobs/index.js';
import { createVideoFolders } from '../../src/server/videoFolder/index.js';
import type { AppConfig, Job } from '../../src/shared/types.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { EN_TRACK } from '../helpers/videoFolderFixture.js';
import { createYtDlpModuleHarness, type YtDlpModuleHarness } from '../helpers/ytDlpModule.js';

const SETTINGS_READ_FAILURE = 'settings.json 读取失败';

interface StartedJobs {
  jobs: Jobs;
  harness: YtDlpModuleHarness;
}

const started: StartedJobs[] = [];

afterEach(async () => {
  while (started.length > 0) {
    const entry = started.pop();
    if (!entry) continue;
    await entry.jobs.shutdown();
    await entry.harness.cleanup();
  }
});

async function startJobsWithFailingSettings(
  seed: (defaultDownloadDir: string) => Promise<Job>,
  options: { readsBeforeFailure: number },
): Promise<{ jobs: Jobs; job: Job }> {
  const harness = await createYtDlpModuleHarness();
  await harness.settingsStore.update({ deepseek: { apiKey: 'sk-test' } });
  const dataDir = harness.settingsStore.dataDir;
  const { defaultDownloadDir } = await harness.settingsStore.getConfig();
  const job = await seed(defaultDownloadDir);
  await fs.writeFile(
    path.join(dataDir, 'jobs.json'),
    JSON.stringify({ version: 1, revision: job.revision, jobs: [job] }),
    'utf8',
  );

  let reads = 0;
  const failingSettings = {
    getConfig: async (): Promise<AppConfig> => {
      reads += 1;
      if (reads > options.readsBeforeFailure) {
        throw new Error(SETTINGS_READ_FAILURE);
      }
      return harness.settingsStore.getConfig();
    },
  };
  const jobs = createJobs({
    dataDir,
    settingsStore: failingSettings,
    hostPlatform: harness.hostPlatform,
    ytDlp: harness.ytDlp,
    videoFolders: createVideoFolders({ host: harness.hostPlatform, dataDir }),
    openFolder: async () => {},
    loadSubtitleFonts: async () => ({ chinese: Buffer.alloc(0), source: Buffer.alloc(0) }),
  });
  started.push({ jobs, harness });
  await jobs.ensureLoaded();
  return { jobs, job };
}

describe('Jobs: settings read failure at Stage begin', () => {
  it('turns a settings read failure at begin download into download_failed with the reason', async () => {
    const { jobs, job } = await startJobsWithFailingSettings(
      async (defaultDownloadDir) =>
        makeSeedJob({ id: 'job-1', videoId: 'vid00000001', defaultDownloadDir, status: 'download_failed' }),
      { readsBeforeFailure: 1 },
    );

    const retried = await jobs.retryDownloadJob(job.id);
    expect(retried.status).toBe('queued_download');

    await expect.poll(async () => (await jobs.getJob(job.id))?.status).toBe('download_failed');
    expect((await jobs.getJob(job.id))?.errorMessage).toContain(SETTINGS_READ_FAILURE);
  });

  it('turns a settings read failure at begin translation into translation_failed with the reason', async () => {
    const { jobs, job } = await startJobsWithFailingSettings(
      async (defaultDownloadDir) => {
        const seeded = makeSeedJob({
          id: 'job-1',
          videoId: 'vid00000001',
          defaultDownloadDir,
          status: 'translation_failed',
          subtitleTrack: EN_TRACK,
        });
        const sourceSubtitlePath = path.join(seeded.output.videoFolder, `${seeded.output.baseFileName}.en.srt`);
        await fs.mkdir(seeded.output.videoFolder, { recursive: true });
        await fs.writeFile(sourceSubtitlePath, '1\n00:00:00,000 --> 00:00:01,000\nHello\n', 'utf8');
        return { ...seeded, output: { ...seeded.output, sourceSubtitlePath } };
      },
      { readsBeforeFailure: 1 },
    );

    const retried = await jobs.retryTranslationJob(job.id);
    expect(retried.status).toBe('queued_translation');

    await expect.poll(async () => (await jobs.getJob(job.id))?.errorMessage ?? null).toContain(SETTINGS_READ_FAILURE);
    expect((await jobs.getJob(job.id))?.status).toBe('translation_failed');
  });
});
