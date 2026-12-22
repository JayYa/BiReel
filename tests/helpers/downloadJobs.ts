import type { TestAppHarness } from './testEnv.js';
import { expect, vi } from 'vitest';
import { isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { Job, SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import { readJson } from './narrow.js';

export async function inspectJob(baseUrl: string, url: string) {
  const res = await fetch(baseUrl + '/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  expect(res.status).toBe(201);
  return settledInspection(baseUrl, res);
}
export async function settledInspection(baseUrl: string, res: Response) {
  const job = await readJson(res, isJob);
  return waitForJob(baseUrl, job.id, (j) => j.status === 'inspected' || j.status === 'inspection_failed');
}
export async function postDownload(
  harness: TestAppHarness,
  {
    video,
    qualityHeight,
    subtitleTrack,
  }: { video: SourceVideo; qualityHeight: number; subtitleTrack: SubtitleTrack | null },
) {
  const track = subtitleTrack;
  const formats = [...new Set([qualityHeight, ...video.qualities.map((q) => q.height)])].map((height) => ({
    format_id: String(height),
    height,
    width: video.qualities.find((q) => q.height === height)?.orientation === 'portrait' ? height / 2 : height * 2,
    ext: 'mp4',
    vcodec: 'avc1',
    acodec: 'none',
  }));
  harness.fakeYtDlp?.on('inspect', () => ({
    json: {
      id: video.videoId,
      title: video.title,
      channel: video.channel,
      thumbnail: video.thumbnailUrl,
      duration: video.durationSeconds,
      formats,
      ...(track
        ? {
            [track.origin === 'auto' ? 'automatic_captions' : 'subtitles']: {
              [track.languageCode]: [{ ext: 'vtt', name: track.languageName }],
            },
          }
        : {}),
    },
  }));
  const inspected = await inspectJob(harness.baseUrl, video.canonicalUrl);
  expect(inspected.status).toBe('inspected');
  return fetch(harness.baseUrl + '/api/jobs/' + inspected.id + '/start-download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qualityHeight, subtitleTrackId: track ? track.origin + ':' + track.languageCode : null }),
  });
}
export async function waitForJob(baseUrl: string, jobId: string, predicate: (job: Job) => boolean): Promise<Job> {
  return vi.waitFor(
    async () => {
      const { jobs } = await readJson(await fetch(`${baseUrl}/api/jobs`), isJobsListResponse);
      const job = jobs.find((candidate) => candidate.id === jobId);
      if (!job || !predicate(job)) {
        throw new Error(`Job ${jobId} is still ${job?.status ?? 'missing'}`);
      }
      return job;
    },
    { timeout: 5000 },
  );
}
