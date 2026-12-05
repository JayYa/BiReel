import type { CustomTermsPort } from '../../src/server/subtitles/index.js';
import type { CustomTerm, CustomTermInput } from '../../src/shared/types.js';

export function customTerm(source: string, target: string, note = ''): CustomTerm {
  return { id: `term-${source}-${target}`, source, target, note, origin: 'manual' };
}

export interface FakeCustomTerms extends CustomTermsPort {
  readonly entries: CustomTerm[];
  readonly appended: CustomTermInput[][];
}

export function createFakeCustomTerms(initial: readonly CustomTerm[] = []): FakeCustomTerms {
  const entries = structuredClone([...initial]);
  const appended: CustomTermInput[][] = [];
  return {
    entries,
    appended,
    async readThenAppend(originVideoTitle, analyze) {
      const { result, additions } = await analyze(structuredClone(entries));
      appended.push(structuredClone([...additions]));
      for (const addition of additions) {
        entries.push({
          id: `pre-${entries.length}`,
          ...addition,
          origin: 'preAnalysis',
          originVideoTitle,
        });
      }
      return { result, entries: structuredClone(entries) };
    },
  };
}
