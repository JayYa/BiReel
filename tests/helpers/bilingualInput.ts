import { createSubtitleFontLoader } from '../../src/server/subtitleFontFiles.js';
import type { BilingualSubtitleInput } from '../../src/server/subtitles/index.js';
import { createFakeClock } from './fakeClock.js';
import { createFakeDeepSeek } from './fakeDeepSeek.js';
import { makeEnglishTrack } from './lifecycleJobs.js';

const subtitleFonts = await createSubtitleFontLoader()();

export function srt(...cues: Array<[start: string, end: string, text: string]>): string {
  return cues.map(([start, end, text], idx) => `${idx + 1}\n${start} --> ${end}\n${text}\n`).join('\n');
}

export function dialogues(ass: string): string[] {
  return ass
    .split('\n')
    .filter((line) => line.startsWith('Dialogue: 1,'))
    .map((line) => line.replace(/\{\\an8\\pos\([^)]+\)\}/, ''));
}

export function manualCues(count: number): string {
  return srt(
    ...Array.from({ length: count }, (_, idx): [string, string, string] => [
      `00:${String(idx).padStart(2, '0')}:00,000`,
      `00:${String(idx).padStart(2, '0')}:00,900`,
      `Sentence number ${idx + 1}.`,
    ]),
  );
}

export function bilingualInput(overrides: Partial<BilingualSubtitleInput>): BilingualSubtitleInput {
  return {
    sourceSubtitle: '',
    subtitleTrack: makeEnglishTrack('manual'),
    videoTitle: 'Demo Video',
    orientation: 'landscape',
    fonts: subtitleFonts,
    deepSeek: createFakeDeepSeek(),
    clock: createFakeClock(),
    signal: new AbortController().signal,
    onProgress: () => {},
    ...overrides,
  };
}
