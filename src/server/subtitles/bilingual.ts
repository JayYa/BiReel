import type { SubtitleTrack } from '../../shared/types.js';
import type { Clock } from '../clock.js';
import { customTermsAppearingIn, newPreAnalyzedTerms, type CustomTermsPort } from './customTerms.js';
import type { DeepSeekPort } from './deepSeekPort.js';
import { parseSubtitleCues, preprocessSubtitleCues, renderBilingualAss } from './pipeline.js';
import { preAnalyzeSubtitle } from './preAnalysis.js';
import { translateSubtitleCues, type TranslationProgress } from './translator.js';

export interface BilingualSubtitleInput {
  sourceSubtitle: string;
  subtitleTrack: Pick<SubtitleTrack, 'languageName' | 'languageCode' | 'origin'>;
  videoTitle: string;
  deepSeek: DeepSeekPort;
  customTerms: CustomTermsPort;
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

  const { result: preAnalysis, entries } = await input.customTerms.readThenAppend(videoTitle, async (existing) => {
    const analysis = await preAnalyzeSubtitle({
      cues,
      sourceLanguage,
      videoTitle,
      customTerms: customTermsAppearingIn(existing, cues),
      deepSeek: input.deepSeek,
      clock: input.clock,
      signal: input.signal,
    });
    return { result: analysis, additions: newPreAnalyzedTerms(analysis.terms, existing) };
  });
  const videoCustomTerms = customTermsAppearingIn(entries, cues);

  input.onProgress({ phase: 'translating', completedCues: 0, totalCues: cues.length });

  const bilingualCues = await translateSubtitleCues({
    clock: input.clock,
    cues,
    sourceLanguage,
    videoTitle,
    videoSummary: preAnalysis.videoSummary,
    customTerms: videoCustomTerms,
    deepSeek: input.deepSeek,
    signal: input.signal,
    onProgress: input.onProgress,
  });

  return {
    assContent: renderBilingualAss(bilingualCues, { title: videoTitle }),
    totalCues: cues.length,
  };
}
