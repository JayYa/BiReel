import type { SubtitleTrack } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import { parseSubtitleCues, preprocessSubtitleCues, renderBilingualAss } from './pipeline.js';
import { translateSubtitleCues, type DeepSeekPort, type TranslationProgress } from './translator.js';

export interface BilingualSubtitleInput {
  sourceSubtitle: string;
  subtitleTrack: Pick<SubtitleTrack, 'languageName' | 'languageCode' | 'origin'>;
  videoTitle: string;
  deepSeek: DeepSeekPort;
  clock: Clock;
  signal: AbortSignal;
  onProgress: (progress: TranslationProgress) => void;
}

export interface BilingualSubtitle {
  assContent: string;
  totalCues: number;
}

export async function buildBilingualSubtitle(input: BilingualSubtitleInput): Promise<BilingualSubtitle> {
  const { subtitleTrack, videoTitle } = input;
  const cues = preprocessSubtitleCues(parseSubtitleCues(input.sourceSubtitle), subtitleTrack.origin);
  if (cues.length === 0) {
    throw new Error('预处理后的字幕内容为空，无法翻译。');
  }

  input.onProgress({ completedCues: 0, totalCues: cues.length });

  const bilingualCues = await translateSubtitleCues({
    clock: input.clock,
    cues,
    sourceLanguage: `${subtitleTrack.languageName} (${subtitleTrack.languageCode})`,
    videoTitle,
    deepSeek: input.deepSeek,
    signal: input.signal,
    onProgress: input.onProgress,
  });

  return {
    assContent: renderBilingualAss(bilingualCues, { title: videoTitle }),
    totalCues: cues.length,
  };
}
