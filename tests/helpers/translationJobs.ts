import type { SourceVideo } from '../../src/shared/types.js';

export function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  const videoId = overrides.videoId ?? 'trVid000001';
  return {
    videoId,
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'Building Reliable Systems: Part 1?',
    channel: overrides.channel ?? 'Engineering Channel',
    thumbnailUrl: overrides.thumbnailUrl ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: overrides.durationSeconds ?? 180,
    durationText: overrides.durationText ?? '03:00',
    qualities: overrides.qualities ?? [
      {
        height: 1080,
        orientation: 'landscape',
        label: '1080p',
        fps: 60,
        estimatedSizeBytes: 50_000_000,
        estimatedSizeText: '约 47.7 MB',
      },
    ],
    defaultQualityHeight: overrides.defaultQualityHeight ?? 1080,
    subtitleTracks: overrides.subtitleTracks ?? [],
    defaultSubtitleTrackId: overrides.defaultSubtitleTrackId ?? null,
  };
}

export {
  answerPreAnalysis,
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  waitForCondition,
} from './lifecycleJobs.js';
