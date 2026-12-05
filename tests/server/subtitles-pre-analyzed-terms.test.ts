import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, srt } from '../helpers/bilingualInput.js';
import {
  createTempCustomTermsStore,
  customTerm,
  customTermsStoreWith,
  storedTerms,
} from '../helpers/customTermsStore.js';
import { createFakeDeepSeek, deepSeekFailure } from '../helpers/fakeDeepSeek.js';
import { required } from '../helpers/narrow.js';

type ReplyTerm = { source: string; target: string; note?: string };

function analysisReply(terms: ReplyTerm[], summary = '测试视频摘要'): string {
  return JSON.stringify({ summary, terms });
}

function cueTexts(...texts: string[]): string {
  return srt(
    ...texts.map((text, idx): [string, string, string] => [
      `00:${String(idx).padStart(2, '0')}:00,000`,
      `00:${String(idx).padStart(2, '0')}:00,900`,
      text,
    ]),
  );
}

describe('Pre-analyzed Terms', () => {
  it('appends terms found by Pre-analysis as Pre-analyzed Terms from this video and uses them in the same translation', async () => {
    const deepSeek = createFakeDeepSeek(undefined, () =>
      analysisReply([{ source: 'Lex Fridman', target: '莱克斯·弗里德曼', note: '播客主持人' }]),
    );
    const customTerms = createTempCustomTermsStore();

    await buildBilingualSubtitle(
      input({ sourceSubtitle: cueTexts('Lex Fridman joins us.'), videoTitle: 'Podcast #1', deepSeek, customTerms }),
    );

    expect(await storedTerms(customTerms)).toEqual([
      expect.objectContaining({
        source: 'Lex Fridman',
        target: '莱克斯·弗里德曼',
        note: '播客主持人',
        origin: 'preAnalysis',
        originVideoTitle: 'Podcast #1',
      }),
    ]);
    expect(deepSeek.requestOrder).toEqual(['preAnalysis', 'translation']);
    expect(required(deepSeek.calls[0], 'batch').userMessage).toContain(
      '- Lex Fridman → 莱克斯·弗里德曼（适用场景：播客主持人）',
    );
  });

  it('shows Pre-analysis the Custom Terms in this video, keeps them unchanged, and only appends genuinely new meanings', async () => {
    const existing = [
      customTerm('Transformer', '变换器', '机器学习'),
      customTerm('Lex Fridman', ''),
      customTerm('Kubernetes', 'K8s'),
    ];
    const deepSeek = createFakeDeepSeek(undefined, () =>
      analysisReply([
        { source: 'transformer', target: '变换器', note: '深度学习模型' },
        { source: 'Transformer', target: '变压器', note: '电力设备' },
        { source: 'LEX FRIDMAN', target: '' },
        { source: 'grid', target: '电网', note: '电力' },
      ]),
    );
    const customTerms = await customTermsStoreWith(existing);

    await buildBilingualSubtitle(
      input({
        sourceSubtitle: cueTexts('Lex Fridman asks how a transformer feeds the grid.'),
        videoTitle: 'Power Talk',
        deepSeek,
        customTerms,
      }),
    );

    const request = required(deepSeek.preAnalysisCalls[0], 'Pre-analysis request').userMessage;
    expect(request).toContain('- Transformer → 变换器（适用场景：机器学习）');
    expect(request).toContain('- Lex Fridman → 保留原文');
    expect(request).not.toContain('K8s');
    expect((await storedTerms(customTerms)).map(({ source, target, note }) => ({ source, target, note }))).toEqual([
      ...existing,
      { source: 'Transformer', target: '变压器', note: '电力设备' },
      { source: 'grid', target: '电网', note: '电力' },
    ]);
    expect((await storedTerms(customTerms)).slice(0, 3).map((entry) => entry.origin)).toEqual([
      'manual',
      'manual',
      'manual',
    ]);
  });

  it('keeps at most 50 terms per segment and lets the first segment win when segments translate one term differently', async () => {
    const longLine = (idx: number) => `Line ${idx} ${'x'.repeat(990)}.`;
    const sourceSubtitle = cueTexts(...Array.from({ length: 70 }, (_, idx) => longLine(idx + 1)));
    const numbered = Array.from({ length: 54 }, (_, idx) => ({ source: `Term${idx + 1}`, target: `术语${idx + 1}` }));
    const deepSeek = createFakeDeepSeek(undefined, (call) =>
      call.subtitleText.startsWith('Line 1 ')
        ? analysisReply([{ source: 'Shared', target: '甲' }, ...numbered])
        : analysisReply([
            { source: 'shared', target: '乙' },
            { source: 'Other', target: '其他' },
          ]),
    );
    const customTerms = createTempCustomTermsStore();

    await buildBilingualSubtitle(input({ sourceSubtitle, deepSeek, customTerms }));

    expect(deepSeek.preAnalysisCalls).toHaveLength(2);
    expect((await storedTerms(customTerms)).map(({ source, target, note }) => ({ source, target, note }))).toEqual([
      { source: 'Shared', target: '甲', note: '' },
      ...numbered.slice(0, 49).map((term) => ({ ...term, note: '' })),
      { source: 'Other', target: '其他', note: '' },
    ]);
  });

  it('writes nothing when Pre-analysis fails', async () => {
    const deepSeek = createFakeDeepSeek(undefined, () => {
      throw deepSeekFailure('DeepSeek 认证失败（HTTP 401）', false);
    });
    const customTerms = createTempCustomTermsStore();

    await expect(
      buildBilingualSubtitle(input({ sourceSubtitle: cueTexts('Lex Fridman joins us.'), deepSeek, customTerms })),
    ).rejects.toMatchObject({
      code: 'PRE_ANALYSIS_FAILED',
      message: '全文预分析失败：DeepSeek 认证失败（HTTP 401）',
    });
    expect(await customTerms.list()).toEqual({ version: 0, entries: [] });
  });

  it('keeps the Pre-analyzed Terms when the translation fails afterwards', async () => {
    const deepSeek = createFakeDeepSeek(
      () => {
        throw deepSeekFailure('DeepSeek 认证失败（HTTP 401）', false);
      },
      () => analysisReply([{ source: 'Lex Fridman', target: '' }]),
    );
    const customTerms = createTempCustomTermsStore();

    await expect(
      buildBilingualSubtitle(input({ sourceSubtitle: cueTexts('Lex Fridman joins us.'), deepSeek, customTerms })),
    ).rejects.toThrow('认证失败');
    expect(await storedTerms(customTerms)).toEqual([
      expect.objectContaining({ source: 'Lex Fridman', origin: 'preAnalysis' }),
    ]);
  });
});
