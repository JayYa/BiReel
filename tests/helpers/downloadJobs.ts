import type { TestAppHarness } from './testEnv.js';
import { expect, vi } from 'vitest';
import { isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { Job, SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import { readJson } from './narrow.js';

export function makeDownloadSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  return {
    videoId: overrides.videoId ?? 'dQw4w9WgXcQ',
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${overrides.videoId ?? 'dQw4w9WgXcQ'}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${overrides.videoId ?? 'dQw4w9WgXcQ'}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'How: To Build <AI> Agents?',
    channel: overrides.channel ?? 'BiReel Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    durationSeconds: overrides.durationSeconds ?? 120,
    durationText: overrides.durationText ?? '02:00',
    qualities: overrides.qualities ?? [
      {
        height: 1080,
        orientation: 'landscape',
        label: '1080p',
        fps: 60,
        estimatedSizeBytes: 50_000_000,
        estimatedSizeText: '约 47.7 MB',
      },
      {
        height: 720,
        orientation: 'landscape',
        label: '720p',
        fps: 30,
        estimatedSizeBytes: 25_000_000,
        estimatedSizeText: '约 23.8 MB',
      },
    ],
    defaultQualityHeight: overrides.defaultQualityHeight ?? 1080,
    subtitleTracks: overrides.subtitleTracks ?? [],
    defaultSubtitleTrackId: overrides.defaultSubtitleTrackId ?? null,
  };
}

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
export async function createDownloadJob(
  harness: TestAppHarness,
  video: SourceVideo = makeDownloadSourceVideo(),
  subtitleTrack: SubtitleTrack | null = null,
): Promise<Job> {
  const res = await postDownload(harness, { video, qualityHeight: video.defaultQualityHeight ?? 1080, subtitleTrack });
  expect(res.status).toBe(200);
  return readJson(res, isJob);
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
