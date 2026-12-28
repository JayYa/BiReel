import { required } from '../helpers/narrow.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { systemClock } from '../../src/server/clock.js';
import { JobLedger } from '../../src/server/jobs/jobLedger.js';
import { createVideoFolders } from '../../src/server/videoFolder/index.js';
import type { JobSseEvent, JobStatus } from '../../src/shared/types.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';

async function setup() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-ledger-'));
  onTestFinished(() => fs.rm(dataDir, { recursive: true, force: true }));
  const folders = createVideoFolders({ dataDir, host: createFakeHostPlatform('linux') });
  const ledger = new JobLedger(dataDir, systemClock, folders);
  async function add(id: string, status: JobStatus, root: string) {
    const job = makeSeedJob({ id, status, videoId: 'lcVid000001', defaultDownloadDir: path.join(dataDir, root) });
    const folder = job.output.videoFolder;
    await fs.mkdir(folder, { recursive: true });
    if (status === 'completed') {
      job.output.exportVideoPath = path.join(folder, job.output.baseFileName + '.export.mp4');
      await fs.writeFile(job.output.exportVideoPath, 'previous');
    }
    await ledger.create(() => ({ kind: 'create', job }));
    return job;
  }
  return { ledger, add };
}

it('protects a Video Folder while an active sibling uses an equivalent path', async () => {
  const { ledger, add } = await setup();
  const job = await add('target', 'cancelled', 'old');
  await add('sibling', 'exporting', 'old');
  job.output.videoFolder += '/.';
  expect(await ledger.isVideoFolderInUse(job)).toBe(true);
  await ledger.transition('sibling', (current) => ({ ok: true, job: { ...current, status: 'completed' } }));
  expect(await ledger.isVideoFolderInUse(job)).toBe(false);
});

it.each([
  ['completed', 'queued_export'],
  ['downloading', 'queued_translation'],
] as const)('keeps a sibling Exported Video when a Job moves from %s to %s', async (from, status) => {
  const { ledger, add } = await setup();
  await add('target', from, 'same');
  const sibling = await add('sibling', 'completed', 'same');
  await expect(
    ledger.transition('target', (current) => ({ ok: true, job: { ...current, status } })),
  ).resolves.toMatchObject({ kind: 'applied' });
  expect(await ledger.getById(sibling.id)).toMatchObject({
    revision: 2,
    output: { exportVideoPath: sibling.output.exportVideoPath },
  });
  await expect(fs.readFile(required(sibling.output.exportVideoPath), 'utf8')).resolves.toBe('previous');
});

it.each(['queued_download', 'queued_translation', 'queued_export'] as const)(
  'blocks %s while a sibling is exporting',
  async (status) => {
    const { ledger, add } = await setup();
    await add('target', 'completed', 'same');
    await add('sibling', 'exporting', 'same');
    const before = await ledger.snapshot();
    await expect(
      ledger.transition('target', (current) => ({ ok: true, job: { ...current, status } })),
    ).resolves.toMatchObject({ kind: 'rejected', rejection: { code: 'JOB_IS_ACTIVE' } });
    expect(await ledger.snapshot()).toEqual(before);
  },
);

it('fails a relocated download in its original Video Folder if the destination is busy', async () => {
  const { ledger, add } = await setup();
  const target = await add('target', 'queued_download', 'old');
  const busy = await add('busy', 'downloading', 'new');
  await expect(
    ledger.transition(target.id, (current) => ({
      ok: true,
      job: {
        ...current,
        status: 'downloading',
        output: { ...busy.output, videoFolder: busy.output.videoFolder + '/.' },
      },
    })),
  ).resolves.toMatchObject({ kind: 'applied', job: { status: 'download_failed', output: target.output } });
});

it.each([
  ['download_failed', 'queued_download', true],
  ['queued_download', 'downloading', false],
] as const)(
  'cleans stale exports and publishes sibling revisions before %s becomes %s',
  async (from, status, clearOriginal) => {
    const { ledger, add } = await setup();
    const target = await add('target', from, 'old');
    const original = await add('original', 'completed', 'old');
    const destination = await add('destination', 'completed', 'new');
    const events: JobSseEvent[] = [];
    ledger.subscribe((event) => events.push(event));
    const before = await ledger.snapshot();
    const output = { ...target.output, videoFolder: destination.output.videoFolder };
    await expect(
      ledger.transition(target.id, (current) => ({ ok: true, job: { ...current, status, output } })),
    ).resolves.toMatchObject({ kind: 'applied' });
    const changed = clearOriginal ? [destination, original] : [destination];
    expect(events).toMatchObject(
      [...changed, target].map((job, index) => ({
        type: 'job_updated',
        job: { id: job.id, revision: before.revision + index + 1, output: { exportVideoPath: null } },
      })),
    );
    for (const job of changed) {
      await expect(fs.stat(required(job.output.exportVideoPath))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await ledger.getById(job.id)).toMatchObject({ output: { exportVideoPath: null } });
    }
    if (!clearOriginal) {
      await expect(fs.readFile(required(original.output.exportVideoPath), 'utf8')).resolves.toBe('previous');
      expect(await ledger.getById(original.id)).toMatchObject({ output: original.output });
    }
    expect(before.jobs.find((job) => job.id === destination.id)?.output.exportVideoPath).toBe(
      destination.output.exportVideoPath,
    );
  },
);

it('invalidates a sibling Exported Video when retrying a failed translation', async () => {
  const { ledger, add } = await setup();
  const target = await add('target', 'translation_failed', 'same');
  const sibling = await add('sibling', 'completed', 'same');
  const events: JobSseEvent[] = [];
  ledger.subscribe((event) => events.push(event));
  const before = await ledger.snapshot();
  await expect(
    ledger.transition(target.id, (current) => ({
      ok: true,
      job: {
        ...current,
        status: 'queued_translation',
      },
    })),
  ).resolves.toMatchObject({ kind: 'applied' });
  expect(events).toMatchObject([
    { type: 'job_updated', job: { id: sibling.id, revision: before.revision + 1, output: { exportVideoPath: null } } },
    { type: 'job_updated', job: { id: target.id, revision: before.revision + 2, status: 'queued_translation' } },
  ]);
  await expect(fs.stat(required(sibling.output.exportVideoPath))).rejects.toMatchObject({ code: 'ENOENT' });
});
