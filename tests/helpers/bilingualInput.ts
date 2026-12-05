import type { BilingualSubtitleInput } from '../../src/server/subtitles/index.js';
import { createFakeClock } from './fakeClock.js';
import { createTempCustomTermsStore } from './customTermsStore.js';
import { createFakeDeepSeek } from './fakeDeepSeek.js';
import { makeEnglishTrack } from './lifecycleJobs.js';

export function srt(...cues: Array<[start: string, end: string, text: string]>): string {
  return cues.map(([start, end, text], idx) => `${idx + 1}\n${start} --> ${end}\n${text}\n`).join('\n');
}

export function bilingualInput(overrides: Partial<BilingualSubtitleInput>): BilingualSubtitleInput {
  return {
    jobId: 'job-1',
    sourceSubtitle: '',
    subtitleTrack: makeEnglishTrack('manual'),
    videoTitle: 'Demo Video',
    deepSeek: createFakeDeepSeek(),
    customTerms: createTempCustomTermsStore(),
    clock: createFakeClock(),
    signal: new AbortController().signal,
    onProgress: () => {},
    ...overrides,
  };
}
