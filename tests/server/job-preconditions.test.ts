import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { JobLedger } from '../../src/server/jobLedger.js';
import { createJobPreconditions } from '../../src/server/jobPreconditions.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { EN_TRACK, makeVideoFolders } from '../helpers/videoFolderFixture.js';

describe('Job preconditions at Stage begin', () => {
  it('turns a settings read failure at begin download into download_failed with the reason', async () => {
    const preconditions = createJobPreconditions({
      settingsStore: { getConfig: () => Promise.reject(new Error('settings.json 读取失败')) },
      videoFolders: makeVideoFolders(),
      jobs: new JobLedger(path.join(os.tmpdir(), 'bireel-preconditions-ledger'), createFakeClock()),
    });
    const job = makeSeedJob({
      id: 'job-1',
      videoId: 'vid00000001',
      defaultDownloadDir: path.join(os.tmpdir(), 'bireel-preconditions'),
      status: 'queued_download',
    });

    const transition = await preconditions.beginDownload(job);
    const result = transition(job);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.status).toBe('download_failed');
    expect(result.job.errorMessage).toContain('settings.json 读取失败');
  });

  it('turns a settings read failure at begin translation into translation_failed with the reason', async () => {
    const preconditions = createJobPreconditions({
      settingsStore: { getConfig: () => Promise.reject(new Error('settings.json 读取失败')) },
      videoFolders: makeVideoFolders(),
      jobs: new JobLedger(path.join(os.tmpdir(), 'bireel-preconditions-ledger'), createFakeClock()),
    });
    const job = makeSeedJob({
      id: 'job-1',
      videoId: 'vid00000001',
      defaultDownloadDir: path.join(os.tmpdir(), 'bireel-preconditions'),
      status: 'queued_translation',
      subtitleTrack: EN_TRACK,
    });

    const transition = await preconditions.beginTranslation(job);
    const result = transition(job);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.status).toBe('translation_failed');
    expect(result.job.errorMessage).toContain('settings.json 读取失败');
  });
});
