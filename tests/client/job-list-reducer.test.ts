import { describe, expect, it } from 'vitest';
import { initialJobListState, reduceJobList, selectJobs } from '../../src/client/jobList.js';
import type { Job, JobStatus } from '../../src/shared/types.js';

function makeJob(id: string, status: JobStatus, revision: number, createdAt = '2026-01-01T00:00:00.000Z'): Job {
  return {
    id,
    videoId: 'jlVid000001',
    canonicalUrl: 'https://www.youtube.com/watch?v=jlVid000001',
    title: `Job ${id}`,
    channel: null,
    thumbnailUrl: null,
    durationSeconds: 180,
    durationText: '03:00',
    qualityHeight: 1080,
    qualityLabel: '1080p',
    orientation: 'landscape',
    subtitleTrack: null,
    status,
    downloadProgress: {
      percent: 0,
      speedText: null,
      totalSizeText: null,
      downloadedText: null,
      etaText: null,
    },
    translationProgress: null,
    output: {
      videoFolder: '',
      baseFileName: '',
      videoFilePath: null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: null,
      bilingualSubtitlePath: null,
    },
    errorMessage: null,
    createdAt,
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    revision,
  };
}

describe('Job list reducer: single Job input', () => {
  it('inserts a Job it has not seen yet', () => {
    const job = makeJob('job-1', 'queued_download', 1);

    const state = reduceJobList(initialJobListState, { type: 'job', job });

    expect(selectJobs(state)).toEqual([job]);
  });

  it('replaces a known Job when the incoming one has a higher revision', () => {
    const queued = makeJob('job-1', 'queued_download', 1);
    const downloading = makeJob('job-1', 'downloading', 2);
    const state = reduceJobList(initialJobListState, { type: 'job', job: queued });

    const next = reduceJobList(state, { type: 'job', job: downloading });

    expect(selectJobs(next)).toEqual([downloading]);
  });

  it('keeps the local Job when a late arrival carries a lower revision', () => {
    const downloading = makeJob('job-1', 'downloading', 3);
    const lateQueued = makeJob('job-1', 'queued_download', 2);
    const state = reduceJobList(initialJobListState, { type: 'job', job: downloading });

    const next = reduceJobList(state, { type: 'job', job: lateQueued });

    expect(selectJobs(next)).toEqual([downloading]);
  });

  it('keeps the local Job when the incoming one has the same revision', () => {
    const local = makeJob('job-1', 'downloading', 4);
    const sameRevision = makeJob('job-1', 'cancelled', 4);
    const state = reduceJobList(initialJobListState, { type: 'job', job: local });

    const next = reduceJobList(state, { type: 'job', job: sameRevision });

    expect(selectJobs(next)).toEqual([local]);
  });
});

describe('Job list reducer: deleted input', () => {
  it('drops a single Job that arrives after its deletion, whatever its revision', () => {
    const job = makeJob('job-1', 'downloading', 2);
    const state = reduceJobList(initialJobListState, { type: 'job', job });
    const deleted = reduceJobList(state, { type: 'deleted', jobId: 'job-1' });

    const lateUpdate = reduceJobList(deleted, {
      type: 'job',
      job: makeJob('job-1', 'downloading', 99),
    });

    expect(selectJobs(lateUpdate)).toEqual([]);
  });

  it('leaves other Jobs and their later updates untouched', () => {
    const kept = makeJob('job-2', 'queued_download', 1);
    let state = reduceJobList(initialJobListState, {
      type: 'job',
      job: makeJob('job-1', 'downloading', 2),
    });
    state = reduceJobList(state, { type: 'job', job: kept });
    state = reduceJobList(state, { type: 'deleted', jobId: 'job-1' });

    const keptUpdate = makeJob('job-2', 'downloading', 3);
    const next = reduceJobList(state, { type: 'job', job: keptUpdate });

    expect(selectJobs(next)).toEqual([keptUpdate]);
  });
});

describe('Job list reducer: snapshot input', () => {
  it('keeps a local Job that is newer than its copy in a stale snapshot', () => {
    const downloading = makeJob('job-1', 'downloading', 5);
    const state = reduceJobList(initialJobListState, { type: 'job', job: downloading });

    const next = reduceJobList(state, {
      type: 'snapshot',
      jobs: [makeJob('job-1', 'queued_download', 3)],
      revision: 4,
    });

    expect(selectJobs(next)).toEqual([downloading]);
  });

  it('keeps a local Job created after the snapshot was taken', () => {
    const created = makeJob('job-new', 'queued_download', 7);
    const state = reduceJobList(initialJobListState, { type: 'job', job: created });

    const next = reduceJobList(state, { type: 'snapshot', jobs: [], revision: 6 });

    expect(selectJobs(next)).toEqual([created]);
  });

  it('removes a local Job the snapshot no longer lists because the server deleted it', () => {
    const removed = makeJob('job-gone', 'completed', 2);
    const state = reduceJobList(initialJobListState, { type: 'job', job: removed });

    const next = reduceJobList(state, { type: 'snapshot', jobs: [], revision: 5 });

    expect(selectJobs(next)).toEqual([]);
  });

  it('drops a Job from the snapshot that was already deleted locally', () => {
    const state = reduceJobList(
      reduceJobList(initialJobListState, {
        type: 'job',
        job: makeJob('job-1', 'downloading', 2),
      }),
      { type: 'deleted', jobId: 'job-1' },
    );

    const next = reduceJobList(state, {
      type: 'snapshot',
      jobs: [makeJob('job-1', 'downloading', 3)],
      revision: 3,
    });

    expect(selectJobs(next)).toEqual([]);
  });
});

describe('Job list reducer: ordering', () => {
  it('lists Jobs newest-created first, whatever order they arrived in', () => {
    const oldest = makeJob('job-a', 'completed', 9, '2026-01-01T00:00:00.000Z');
    const middle = makeJob('job-b', 'completed', 2, '2026-01-02T00:00:00.000Z');
    const newest = makeJob('job-c', 'downloading', 10, '2026-01-03T00:00:00.000Z');
    let state = reduceJobList(initialJobListState, {
      type: 'snapshot',
      jobs: [middle, oldest],
      revision: 9,
    });
    state = reduceJobList(state, { type: 'job', job: newest });
    state = reduceJobList(state, { type: 'snapshot', jobs: [oldest, middle], revision: 9 });

    expect(selectJobs(state)).toEqual([newest, middle, oldest]);
  });

  it('orders Jobs created in the same millisecond the same way whatever order they arrived in', () => {
    const createdAt = '2026-01-05T00:00:00.000Z';
    const first = makeJob('job-x', 'queued_download', 1, createdAt);
    const second = makeJob('job-y', 'queued_download', 2, createdAt);

    const arrivedXY = [first, second].reduce(
      (state, job) => reduceJobList(state, { type: 'job', job }),
      initialJobListState,
    );
    const arrivedYX = [second, first].reduce(
      (state, job) => reduceJobList(state, { type: 'job', job }),
      initialJobListState,
    );

    expect(selectJobs(arrivedXY)).toEqual([second, first]);
    expect(selectJobs(arrivedYX)).toEqual([second, first]);
  });
});
