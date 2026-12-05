import type { CustomTerm } from '../../shared/types.js';
import type { SubtitleCue } from './pipeline.js';

export interface CustomTermsPort {
  read(): Promise<readonly CustomTerm[]>;
}

type MatchableTerm = Pick<CustomTerm, 'source'>;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD_CHAR_BEFORE = '(?<![\\p{L}\\p{N}_])';
const WORD_CHAR_AFTER = '(?![\\p{L}\\p{N}_])';
const ENGLISH_SUFFIX = "(?:s|es|['’]s)?";

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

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
