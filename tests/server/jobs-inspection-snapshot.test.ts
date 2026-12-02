import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CookieSource, Job, SourceVideo } from '../../src/shared/types.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp, type FakeYtDlpHandlers, type YtDlpCall } from '../helpers/fakeYtDlp.js';
import { isJob, isSourceVideo } from '../../src/shared/payloadGuards.js';
import { parseJson, readJson } from '../helpers/narrow.js';
import { arrayOf, isRecord, objectOf } from '../../src/shared/guards.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

const VIDEO_ID = 'snapVid0001';
const VIDEO_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

function rawInspection(title = 'Snapshot Demo'): Record<string, unknown> {
  return {
    id: VIDEO_ID,
    title,
    channel: 'Snapshot Lab',
    duration: 60,
    formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, fps: 30 }],
    automatic_captions: {
      'en-orig': [{ ext: 'vtt', url: 'https://example.test/en-orig.vtt' }],
    },
  };
}

const ONE_HOUR_MS = 60 * 60 * 1000;

const harnesses: TestAppHarness[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) {
    await harnesses.pop()?.cleanup();
  }
});

async function startApp(handlers: FakeYtDlpHandlers = {}, clock = createFakeClock()) {
  const fakeYtDlp = createFakeYtDlp({
    inspect: (call) => ({ json: { ...rawInspection(), id: new URL(call.url ?? '').searchParams.get('v') } }),
    download: (_call, ctx) => ({ files: { [ctx.outputPath('mp4')]: 'video' } }),
    ...handlers,
  });
  const harness = await createTestApp({ fakeYtDlp, hostPlatform: createFakeHostPlatform('linux', { clock }) });
  harnesses.push(harness);
  return { harness, fakeYtDlp, clock };
}

async function inspect(harness: TestAppHarness, videoId = VIDEO_ID): Promise<SourceVideo> {
  const res = await fetch(`${harness.baseUrl}/api/videos/inspect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}` }),
  });
  expect(res.status).toBe(200);
  return readJson(res, isSourceVideo);
}

async function putCookieSource(harness: TestAppHarness, cookieSource: CookieSource): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookieSource }),
  });
  expect(res.status).toBe(200);
}

describe('Job download reuses the Inspection Snapshot', () => {
  async function createJob(harness: TestAppHarness, video: SourceVideo): Promise<Job> {
    const res = await fetch(`${harness.baseUrl}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video, qualityHeight: 1080, subtitleTrack: null }),
    });
    expect(res.status).toBe(201);
    return readJson(res, isJob);
  }

  function downloads(calls: readonly YtDlpCall[]): YtDlpCall[] {
    return calls.filter((call) => call.action === 'download');
  }

  async function post(harness: TestAppHarness, route: string): Promise<Response> {
    return fetch(`${harness.baseUrl}${route}`, { method: 'POST' });
  }

  it('downloads from the snapshot instead of the URL right after an inspection', async () => {
    let snapshotContent: string | null = null;
    const { harness, fakeYtDlp } = await startApp({
      async download(call, ctx) {
        if (call.inspectionSnapshotPath) snapshotContent = await fs.readFile(call.inspectionSnapshotPath, 'utf8');
        return { files: { [ctx.outputPath('mp4')]: 'video' } };
      },
    });

    const video = await inspect(harness);
    const job = await createJob(harness, video);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const [download, ...rest] = downloads(fakeYtDlp.calls);
    expect(rest).toEqual([]);
    expect(download?.url).toBeUndefined();
    expect(download?.inspectionSnapshotPath).toEqual(expect.any(String));
    expect(JSON.parse(snapshotContent ?? 'null')).toEqual(rawInspection());
  });

  it('downloads from the URL when the snapshot is more than an hour old', async () => {
    const clock = createFakeClock();
    const { harness, fakeYtDlp } = await startApp({}, clock);

    const video = await inspect(harness);
    await clock.advance(ONE_HOUR_MS + 1);
    const job = await createJob(harness, video);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const [download] = downloads(fakeYtDlp.calls);
    expect(download?.url).toBe(VIDEO_URL);
    expect(download?.inspectionSnapshotPath).toBeUndefined();
  });

  it('downloads from the URL when the Cookie Source changed after the inspection', async () => {
    const { harness, fakeYtDlp } = await startApp();

    const video = await inspect(harness);
    await putCookieSource(harness, { mode: 'browser', browser: 'firefox' });
    const job = await createJob(harness, video);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const [download] = downloads(fakeYtDlp.calls);
    expect(download?.url).toBe(VIDEO_URL);
    expect(download?.inspectionSnapshotPath).toBeUndefined();
  });

  it('downloads from the URL when a re-inspection under another Cookie Source could not finish saving its snapshot', async () => {
    const { harness, fakeYtDlp } = await startApp();
    const video = await inspect(harness);
    await putCookieSource(harness, { mode: 'browser', browser: 'firefox' });
    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.meta.json')) throw Object.assign(new Error('EIO: rename'), { code: 'EIO' });
      return realRename(from, to);
    });
    await inspect(harness);
    vi.restoreAllMocks();
    await putCookieSource(harness, { mode: 'none' });

    const job = await createJob(harness, video);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const [download] = downloads(fakeYtDlp.calls);
    expect(download?.url).toBe(VIDEO_URL);
    expect(download?.inspectionSnapshotPath).toBeUndefined();
  });

  it('falls back once to a URL download when the snapshot download fails', async () => {
    const { harness, fakeYtDlp } = await startApp({
      download(call, ctx) {
        if (call.inspectionSnapshotPath) return { stderr: 'ERROR: snapshot stream expired', exitCode: 1 };
        return { files: { [ctx.outputPath('mp4')]: 'video' } };
      },
    });

    const job = await createJob(harness, await inspect(harness));
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const sources = downloads(fakeYtDlp.calls).map((call) => (call.inspectionSnapshotPath ? 'snapshot' : call.url));
    expect(sources).toEqual(['snapshot', VIDEO_URL]);
  });

  it('reports the URL download error when both the snapshot and the URL downloads fail', async () => {
    const { harness, fakeYtDlp } = await startApp({
      download(call) {
        return call.inspectionSnapshotPath
          ? { stderr: 'ERROR: snapshot stream expired', exitCode: 1 }
          : { stderr: 'ERROR: url extraction timed out', exitCode: 1 };
      },
    });

    const job = await createJob(harness, await inspect(harness));
    const failed = await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'download_failed');

    expect(downloads(fakeYtDlp.calls)).toHaveLength(2);
    expect(failed.errorMessage).toContain('url extraction timed out');
    expect(failed.errorMessage).not.toContain('snapshot stream expired');
  });

  it('keeps the snapshot for the MKV retry when the MP4 merge is incompatible', async () => {
    const { harness, fakeYtDlp } = await startApp({
      download(call, ctx) {
        if (call.mergeOutputFormat === 'mp4/mkv') {
          return { stderr: 'ERROR: Could not write header for output file', exitCode: 1 };
        }
        return { files: { [ctx.outputPath('mkv')]: 'video' } };
      },
    });

    const job = await createJob(harness, await inspect(harness));
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const attempts = downloads(fakeYtDlp.calls).map((call) => [
      call.mergeOutputFormat,
      call.inspectionSnapshotPath !== undefined,
    ]);
    expect(attempts).toEqual([
      ['mp4/mkv', true],
      ['mkv', true],
    ]);
  });

  it('stops without a URL download when a snapshot download is cancelled', async () => {
    let started!: () => void;
    const downloadStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { harness, fakeYtDlp } = await startApp({
      async download(_call, ctx) {
        started();
        await ctx.waitForAbort();
        return { exitCode: 1 };
      },
    });

    const job = await createJob(harness, await inspect(harness));
    await downloadStarted;
    expect((await post(harness, `/api/jobs/${job.id}/cancel`)).status).toBe(200);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'cancelled');

    expect(downloads(fakeYtDlp.calls).map((call) => call.inspectionSnapshotPath !== undefined)).toEqual([true]);
  });

  it('downloads from the URL on a manual download retry', async () => {
    let failNext = true;
    const { harness, fakeYtDlp } = await startApp({
      download(call, ctx) {
        if (failNext && !call.inspectionSnapshotPath) {
          failNext = false;
          return { stderr: 'ERROR: url extraction timed out', exitCode: 1 };
        }
        if (call.inspectionSnapshotPath) return { stderr: 'ERROR: snapshot stream expired', exitCode: 1 };
        return { files: { [ctx.outputPath('mp4')]: 'video' } };
      },
    });

    const job = await createJob(harness, await inspect(harness));
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'download_failed');
    const before = downloads(fakeYtDlp.calls).length;
    expect((await post(harness, `/api/jobs/${job.id}/retry-download`)).status).toBe(200);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const retried = downloads(fakeYtDlp.calls).slice(before);
    expect(retried.map((call) => [call.url, call.inspectionSnapshotPath])).toEqual([[VIDEO_URL, undefined]]);
  });

  it('downloads from the newest snapshot after the video is inspected again', async () => {
    let inspections = 0;
    let snapshotText = 'null';
    const { harness } = await startApp({
      inspect: () => {
        inspections += 1;
        return { json: rawInspection(`Snapshot Demo v${inspections}`) };
      },
      async download(call, ctx) {
        if (call.inspectionSnapshotPath) snapshotText = await fs.readFile(call.inspectionSnapshotPath, 'utf8');
        return { files: { [ctx.outputPath('mp4')]: 'video' } };
      },
    });

    await inspect(harness);
    const video = await inspect(harness);
    const job = await createJob(harness, video);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    expect(JSON.parse(snapshotText)).toEqual(rawInspection('Snapshot Demo v2'));
  });

  it('still downloads from a fresh snapshot after the app restarts', async () => {
    const { harness, fakeYtDlp } = await startApp();

    const video = await inspect(harness);
    await harness.restart();
    const job = await createJob(harness, video);
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');

    const [download] = downloads(fakeYtDlp.calls);
    expect(download?.url).toBeUndefined();
    expect(download?.inspectionSnapshotPath).toEqual(expect.any(String));
  });

  it('keeps the snapshot out of jobs.json and passes no player_client to yt-dlp', async () => {
    const { harness, fakeYtDlp } = await startApp();

    const job = await createJob(harness, await inspect(harness));
    await waitForJob(harness.baseUrl, job.id, (j) => j.status === 'completed');
    const ledger = await fs.readFile(`${harness.dataDir}/jobs.json`, 'utf8');
    const { jobs } = parseJson(ledger, objectOf({ jobs: arrayOf(isRecord) }), 'jobs.json');

    expect(Object.keys(jobs[0] ?? {}).sort()).toEqual(Object.keys(job).sort());
    expect(ledger).not.toContain('inspection-snapshots');
    const actions = fakeYtDlp.calls.map((call) => call.action);
    expect(actions).toEqual(expect.arrayContaining(['inspect', 'download']));
    expect(fakeYtDlp.calls.flatMap((call) => call.argv).join(' ')).not.toContain('player_client');
  });
});

describe('Expired Inspection Snapshots are pruned', () => {
  async function snapshotFiles(harness: TestAppHarness): Promise<string[]> {
    const entries = await fs.readdir(`${harness.dataDir}/inspection-snapshots`);
    return entries.filter((name) => !name.endsWith('.tmp')).sort();
  }

  it('deletes snapshots older than an hour when another video is inspected', async () => {
    const { harness, clock } = await startApp();

    await inspect(harness, 'oldVideo001');
    await clock.advance(ONE_HOUR_MS + 1);
    await inspect(harness, 'newVideo001');

    expect(await snapshotFiles(harness)).toEqual(['newVideo001.info.json', 'newVideo001.meta.json']);
  });

  it('keeps other videos snapshots that are under an hour old', async () => {
    const { harness, clock } = await startApp();

    await inspect(harness, 'staleVid001');
    await clock.advance(30 * 60 * 1000);
    await inspect(harness, 'freshVid001');
    await clock.advance(30 * 60 * 1000 + 1);
    await inspect(harness, 'latestVid01');

    expect(await snapshotFiles(harness)).toEqual([
      'freshVid001.info.json',
      'freshVid001.meta.json',
      'latestVid01.info.json',
      'latestVid01.meta.json',
    ]);
  });

  it('deletes expired snapshots at startup and keeps fresh ones', async () => {
    const { harness, clock } = await startApp();

    await inspect(harness, 'staleVid001');
    await clock.advance(30 * 60 * 1000);
    await inspect(harness, 'freshVid001');
    await clock.advance(30 * 60 * 1000 + 1);
    await harness.restart();

    expect(await snapshotFiles(harness)).toEqual(['freshVid001.info.json', 'freshVid001.meta.json']);
  });

  it('keeps inspecting and starting up when an expired snapshot cannot be deleted', async () => {
    const { harness, clock } = await startApp();
    const lockedInfo = `${harness.dataDir}/inspection-snapshots/aLockedVid1.info.json`;

    await inspect(harness, 'aLockedVid1');
    await inspect(harness, 'staleVid001');
    await fs.rm(lockedInfo);
    await fs.mkdir(lockedInfo);
    await fs.writeFile(`${lockedInfo}/in-use`, 'busy');
    await clock.advance(ONE_HOUR_MS + 1);
    await inspect(harness, 'newVideo001');
    await harness.restart();
    await inspect(harness, 'newVideo002');

    expect(await snapshotFiles(harness)).toEqual([
      'aLockedVid1.info.json',
      'aLockedVid1.meta.json',
      'newVideo001.info.json',
      'newVideo001.meta.json',
      'newVideo002.info.json',
      'newVideo002.meta.json',
    ]);
  });

  it('deletes snapshot files left without a record once they are over an hour old', async () => {
    const { harness, clock } = await startApp();
    const dir = `${harness.dataDir}/inspection-snapshots`;
    await inspect(harness, 'keptVideo01');
    const leftover = async (name: string, ageMs: number) => {
      await fs.writeFile(`${dir}/${name}`, '{}');
      const modifiedAt = new Date(clock.now() - ageMs);
      await fs.utimes(`${dir}/${name}`, modifiedAt, modifiedAt);
    };
    await leftover('crashedVid1.info.json', ONE_HOUR_MS + 1000);
    await leftover('crashedVid1.meta.json.1.2.abc.tmp', ONE_HOUR_MS + 1000);
    await leftover('recentVid01.info.json', 60_000);

    await inspect(harness, 'newVideo001');

    expect((await fs.readdir(dir)).sort()).toEqual([
      'keptVideo01.info.json',
      'keptVideo01.meta.json',
      'newVideo001.info.json',
      'newVideo001.meta.json',
      'recentVid01.info.json',
    ]);
  });
});
