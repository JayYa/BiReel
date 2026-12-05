import { createSubtitleFontLoader } from '../../src/server/subtitleFontFiles.js';
import type { BilingualSubtitleInput } from '../../src/server/subtitles/index.js';
import { createFakeClock } from './fakeClock.js';
import { createFakeDeepSeek } from './fakeDeepSeek.js';
import { makeEnglishTrack } from './lifecycleJobs.js';

const subtitleFonts = await createSubtitleFontLoader()();

export function srt(...cues: Array<[start: string, end: string, text: string]>): string {
  return cues.map(([start, end, text], idx) => `${idx + 1}\n${start} --> ${end}\n${text}\n`).join('\n');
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
