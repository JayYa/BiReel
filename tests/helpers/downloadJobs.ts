import { expect, vi } from 'vitest';
import { isJob, isJobsListResponse } from '../../src/shared/payloadGuards.js';
import type { Job, SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import { readJson } from './narrow.js';
import { makeSourceVideo } from './translationJobs.js';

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

export async function createDownloadJob(
  baseUrl: string,
  video: SourceVideo = makeSourceVideo(),
  subtitleTrack: SubtitleTrack | null = null,
): Promise<Job> {
  const res = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video, qualityHeight: video.defaultQualityHeight, subtitleTrack }),
  });
  expect(res.status).toBe(201);
  return readJson(res, isJob);
}

export async function waitForJob(baseUrl: string, jobId: string, predicate: (job: Job) => boolean): Promise<Job> {
  return vi.waitFor(async () => {
    const { jobs } = await readJson(await fetch(`${baseUrl}/api/jobs`), isJobsListResponse);
    const job = jobs.find((candidate) => candidate.id === jobId);
    if (!job || !predicate(job)) {
      throw new Error(`Job ${jobId} is still ${job?.status ?? 'missing'}`);
    }
    return job;
  });
}
