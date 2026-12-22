import type { SubtitleTrack, VideoOrientation } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import type { DeepSeekPort } from './deepSeekPort.js';
import { prepareBilingualAss, renderBilingualAss } from './assRenderer.js';
import { subsetSubtitleFonts, type SubtitleFontFiles } from './fontEmbedding.js';
import { parseSubtitleCues, preprocessSubtitleCues } from './pipeline.js';
import { preAnalyzeSubtitle } from './preAnalysis.js';
import { translateSubtitleCues, type TranslationProgress } from './translator.js';

export interface BilingualSubtitleInput {
  sourceSubtitle: string;
  subtitleTrack: Pick<SubtitleTrack, 'languageName' | 'languageCode' | 'origin'>;
  videoTitle: string;
  orientation: VideoOrientation;
  fonts: SubtitleFontFiles;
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
  const sourceLanguage = `${subtitleTrack.languageName} (${subtitleTrack.languageCode})`;

  input.onProgress({ phase: 'preAnalyzing', completedCues: 0, totalCues: cues.length });

  const videoSummary = await preAnalyzeSubtitle({
    cues,
    sourceLanguage,
    videoTitle,
    deepSeek: input.deepSeek,
    clock: input.clock,
    signal: input.signal,
  });

  input.onProgress({ phase: 'translating', completedCues: 0, totalCues: cues.length });

  const bilingualCues = await translateSubtitleCues({
    clock: input.clock,
    cues,
    sourceLanguage,
    videoTitle,
    videoSummary,
    deepSeek: input.deepSeek,
    signal: input.signal,
    onProgress: input.onProgress,
  });

  const prepared = prepareBilingualAss(bilingualCues, {
    fonts: input.fonts,
    title: videoTitle,
    orientation: input.orientation,
  });
  const embeddedFonts = await subsetSubtitleFonts(input.fonts, {
    chinese: prepared.chineseRenderedText,
    source: prepared.sourceRenderedText,
  });

  return {
    assContent: renderBilingualAss(prepared, embeddedFonts),
    totalCues: cues.length,
  };
}
