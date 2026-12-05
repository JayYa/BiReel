import type { CustomTermsPort } from '../../src/server/subtitles/index.js';
import type { CustomTerm } from '../../src/shared/types.js';

export function customTerm(source: string, target: string, note = ''): CustomTerm {
  return { id: `term-${source}-${target}`, source, target, note, origin: 'manual' };
}

export function createFakeCustomTerms(entries: readonly CustomTerm[] = []): CustomTermsPort {
  return {
    read: async () => structuredClone([...entries]),
  };
}
