import path from 'node:path';
import type { Job } from '../../src/shared/types.js';

const SEEDED_AT = '2026-01-01T00:00:00.000Z';

export function makeSeedJob(
  overrides: Partial<Job> & {
    id: string;
    videoId: string;
    defaultDownloadDir: string;
    videoFolder?: string;
  },
): Job {
  const { defaultDownloadDir, videoFolder: recordedFolder, ...jobOverrides } = overrides;
  const { videoId } = jobOverrides;
  const title = jobOverrides.title ?? `Seeded ${videoId}`;
  const status = jobOverrides.status ?? 'completed';
  const baseFileName = title;
  const videoFolder = recordedFolder ?? path.join(defaultDownloadDir, `${title} [${videoId}]`);
  return {
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    title,
    channel: 'BiReel Channel',
    thumbnailUrl: null,
    durationSeconds: 30,
    durationText: '00:30',
    qualityHeight: 1080,
    qualityLabel: '1080p',
    orientation: 'landscape',
    subtitleTrack: null,
    status,
    downloadProgress: {
      percent: status === 'completed' ? 100 : null,
      speedText: null,
      totalSizeText: null,
      downloadedText: null,
      etaText: null,
    },
    translationProgress: null,
    exportProgress: null,
    output: {
      videoFolder,
      baseFileName,
      videoFilePath: status === 'completed' && videoFolder ? path.join(videoFolder, `${baseFileName}.mp4`) : null,
      chineseSubtitlePath: null,
      sourceSubtitlePath: null,
      bilingualSubtitlePath: null,
      exportVideoPath: null,
    },
    errorMessage: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    completedAt: status === 'completed' ? SEEDED_AT : null,
    revision: 0,
    ...jobOverrides,
  };
}
