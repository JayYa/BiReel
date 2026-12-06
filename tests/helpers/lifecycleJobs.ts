import http from 'node:http';
import { afterEach } from 'vitest';
import { arrayOf, isNumber, isRecord, isString, objectOf } from '../../src/shared/guards.js';
import type { SourceVideo, SubtitleTrack } from '../../src/shared/types.js';
import { parseJson } from './narrow.js';
import type { TestAppHarness } from './testEnv.js';

export function makeSourceVideo(overrides: Partial<SourceVideo> = {}): SourceVideo {
  const videoId = overrides.videoId ?? 'lcVid000001';
  return {
    videoId,
    canonicalUrl: overrides.canonicalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    originalUrl: overrides.originalUrl ?? `https://www.youtube.com/watch?v=${videoId}`,
    strippedPlaylist: overrides.strippedPlaylist ?? false,
    title: overrides.title ?? 'Lifecycle Test Video',
    channel: overrides.channel ?? 'BiReel Channel',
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

export function makeEnglishTrack(origin: 'manual' | 'auto' = 'manual'): SubtitleTrack {
  return {
    id: `${origin}:en`,
    languageCode: 'en',
    languageName: '英语 (en)',
    origin,
    isChinese: false,
  };
}

export function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  const template = idx === -1 ? undefined : args[idx + 1];
  if (template === undefined) {
    throw new Error(`Expected yt-dlp argv to contain -o <template>, got ${JSON.stringify(args)}`);
  }
  return template.replace(/\.%\(ext\)s$/, '');
}

export interface TargetCue {
  index: number;
  text: string;
}

const isChatMessages = arrayOf(objectOf<{ role: string; content: string }>({ role: isString, content: isString }));
const isTargetCues = arrayOf(objectOf<TargetCue>({ index: isNumber, text: isString }));

export function extractUserMessage(bodyJson: unknown): string {
  const messages = isRecord(bodyJson) && isChatMessages(bodyJson.messages) ? bodyJson.messages : [];
  return messages.find((m) => m.role === 'user')?.content ?? '';
}

export function extractTargetCues(bodyJson: unknown): TargetCue[] {
  const userMsg = extractUserMessage(bodyJson);
  const marker = 'TARGET_CUES_JSON:';
  const idx = userMsg.indexOf(marker);
  if (idx === -1) return [];
  return parseJson(userMsg.slice(idx + marker.length).trim(), isTargetCues, 'TARGET_CUES_JSON');
}

const SUBTITLE_TEXT_MARKER = 'SUBTITLE_TEXT:';

export function isPreAnalysisRequest(bodyJson: unknown): boolean {
  return extractUserMessage(bodyJson).includes(SUBTITLE_TEXT_MARKER);
}

export function extractSubtitleText(bodyJson: unknown): string {
  const userMsg = extractUserMessage(bodyJson);
  const idx = userMsg.indexOf(SUBTITLE_TEXT_MARKER);
  return idx === -1 ? '' : userMsg.slice(idx + SUBTITLE_TEXT_MARKER.length).trim();
}

export function answerPreAnalysis(bodyText: string, res: http.ServerResponse, summary = '测试视频摘要'): boolean {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return false;
  }
  if (!isPreAnalysisRequest(body)) return false;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content: JSON.stringify({ summary }) } }],
    }),
  );
  return true;
}

export function createDeferred<T = void>() {
  const { promise, resolve } = Promise.withResolvers<T>();
  return { promise, resolve };
}

export async function waitForCondition(predicate: () => Promise<boolean> | boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

export function trackLifecycleResources(): { harnesses: TestAppHarness[]; rawServers: http.Server[] } {
  const harnesses: TestAppHarness[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop();
      if (!srv) break;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  return { harnesses, rawServers };
}
