import type { CustomTerm, CustomTermInput } from '../../shared/types.js';
import type { SubtitleCue } from './pipeline.js';
import { collapseWhitespace } from './text.js';

export interface PreAnalysisLock {
  jobId: string;
  videoTitle: string;
}

export interface CustomTermsPort {
  readThenAppend(
    lock: PreAnalysisLock,
    analyze: (entries: readonly CustomTerm[]) => Promise<readonly CustomTermInput[]>,
  ): Promise<readonly CustomTerm[]>;
}

export const KEEP_SOURCE = '保留原文';

export function customTermLines(terms: readonly CustomTermInput[]): string[] {
  const bySource = new Map<string, CustomTermInput[]>();
  for (const term of terms) {
    const key = term.source.toLowerCase();
    bySource.set(key, [...(bySource.get(key) ?? []), term]);
  }
  return [...bySource.values()].flat().map((term) => {
    const target = term.target || KEEP_SOURCE;
    return term.note ? `- ${term.source} → ${target}（适用场景：${term.note}）` : `- ${term.source} → ${target}`;
  });
}

type MatchableTerm = Pick<CustomTerm, 'source'>;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD_CHAR_BEFORE = '(?<![\\p{L}\\p{N}_])';
const WORD_CHAR_AFTER = '(?![\\p{L}\\p{N}_])';
const ENGLISH_SUFFIX = "(?:s|es|['’]s)?";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matcherFor(source: string): ((text: string) => boolean) | null {
  const phrase = collapseWhitespace(source);
  if (!phrase) {
    return null;
  }
  if (CJK.test(phrase)) {
    const needle = phrase.toLowerCase();
    return (text) => text.toLowerCase().includes(needle);
  }
  const words = phrase.split(' ').map(escapeRegExp).join('\\s+');
  const pattern = new RegExp(`${WORD_CHAR_BEFORE}${words}${ENGLISH_SUFFIX}${WORD_CHAR_AFTER}`, 'iu');
  return (text) => pattern.test(text);
}

export function customTermsAppearingIn<T extends MatchableTerm>(
  terms: readonly T[],
  cues: readonly Pick<SubtitleCue, 'text'>[],
): T[] {
  const text = collapseWhitespace(cues.map((cue) => cue.text).join(' '));
  return terms.filter((term) => matcherFor(term.source)?.(text) ?? false);
}
