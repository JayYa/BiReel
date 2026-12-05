import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, srt } from '../helpers/bilingualInput.js';
import { customTerm, customTermsStoreWith } from '../helpers/customTermsStore.js';
import { createFakeDeepSeek } from '../helpers/fakeDeepSeek.js';
import { required } from '../helpers/narrow.js';

describe('Custom Terms in translation', () => {
  function cueTexts(...texts: string[]): string {
    return srt(
      ...texts.map((text, idx): [string, string, string] => [
        `00:${String(idx).padStart(2, '0')}:00,000`,
        `00:${String(idx).padStart(2, '0')}:00,900`,
        text,
      ]),
    );
  }

  function filler(count: number, from = 1): string[] {
    return Array.from({ length: count }, (_, idx) => `Filler sentence ${from + idx}.`);
  }

  it('sends each batch only the Custom Terms its target cues and context use, and never terms absent from the video', async () => {
    const deepSeek = createFakeDeepSeek();
    const customTerms = await customTermsStoreWith([
      customTerm('Kubernetes', 'Kubernetes 集群编排'),
      customTerm('gradient descent', '梯度下降'),
      customTerm('Rust', '锈语言'),
    ]);

    await buildBilingualSubtitle(
      input({
        sourceSubtitle: cueTexts('We deploy on Kubernetes.', ...filler(38), 'Then we run gradient descent.'),
        deepSeek,
        customTerms,
      }),
    );

    const [first, second] = [required(deepSeek.calls[0], 'batch 1'), required(deepSeek.calls[1], 'batch 2')];
    expect(first.userMessage).toContain('- Kubernetes → Kubernetes 集群编排');
    expect(first.userMessage).not.toContain('梯度下降');
    expect(second.userMessage).toContain('- gradient descent → 梯度下降');
    expect(second.userMessage).not.toContain('Kubernetes 集群编排');
    for (const call of deepSeek.calls) {
      expect(call.userMessage).not.toContain('锈语言');
    }
  });

  async function batchTermsFor(source: string, ...texts: string[]): Promise<string> {
    const deepSeek = createFakeDeepSeek();
    await buildBilingualSubtitle(
      input({
        sourceSubtitle: cueTexts(...texts),
        deepSeek,
        customTerms: await customTermsStoreWith([customTerm(source, '指定译法')]),
      }),
    );
    return required(deepSeek.calls[0], 'batch').userMessage;
  }

  it.each([
    ['a multi-word phrase', 'gradient descent', ['We use gradient descent here.']],
    ['regardless of case', 'API', ['The api returns JSON.']],
    ['an English plural with s', 'Transformer', ['Transformers changed NLP.']],
    ['an English plural with es', 'patch', ['Apply the patches.']],
    ['an English possessive', 'Transformer', ["The Transformer's attention layer."]],
    ['across several spaces and a line break', 'gradient descent', ['We use gradient   \ndescent here.']],
    ['a phrase split across neighbouring cues', 'gradient descent', ['Now we run gradient', 'descent on the loss.']],
    ['a Chinese substring', '梯度下降', ['我们使用梯度下降法训练模型。']],
    ['a Japanese substring', '勾配降下', ['ここで勾配降下法を使います。']],
    ['a Korean substring', '경사하강', ['여기서 경사하강법을 씁니다.']],
  ])('matches a Custom Term as %s', async (_rule, source, texts) => {
    expect(await batchTermsFor(source, ...texts)).toContain(`- ${source} → 指定译法`);
  });

  it.each([
    ['inside a longer word', 'API', ['The capital city.']],
    ['as only part of a phrase', 'gradient descent', ['The gradient is steep.']],
    ['with other word endings', 'Transformer', ['Transformerless designs.']],
  ])('does not match a Custom Term %s', async (_rule, source, texts) => {
    expect(await batchTermsFor(source, ...texts)).not.toContain('指定译法');
  });

  it('sends every candidate for one source with its note so the model can choose by context', async () => {
    const deepSeek = createFakeDeepSeek();

    await buildBilingualSubtitle(
      input({
        sourceSubtitle: cueTexts('The transformer hums.'),
        deepSeek,
        customTerms: await customTermsStoreWith([
          customTerm('Transformer', '变换器', '机器学习'),
          customTerm('Lex', ''),
          customTerm('transformer', '变压器', '电力'),
        ]),
      }),
    );

    const call = required(deepSeek.calls[0], 'batch');
    expect(call.userMessage).toContain(
      '- Transformer → 变换器（适用场景：机器学习）\n- transformer → 变压器（适用场景：电力）',
    );
    expect(call.systemMessage).toContain('同一原文有多个候选译法时，结合视频摘要和上下文选择其一');
  });

  it('sends a Custom Term with an empty translation as one to keep in the original', async () => {
    const deepSeek = createFakeDeepSeek();

    await buildBilingualSubtitle(
      input({
        sourceSubtitle: cueTexts('Lex Fridman joins us.'),
        deepSeek,
        customTerms: await customTermsStoreWith([customTerm('Lex Fridman', '')]),
      }),
    );

    const call = required(deepSeek.calls[0], 'batch');
    expect(call.userMessage).toContain('- Lex Fridman → 保留原文');
    expect(call.userMessage).toContain('“保留原文”表示原样保留、不翻译');
  });

  it('sends no Custom Terms section when no term appears in the batch', async () => {
    const deepSeek = createFakeDeepSeek();

    await buildBilingualSubtitle(
      input({
        sourceSubtitle: cueTexts('Nothing special.'),
        deepSeek,
        customTerms: await customTermsStoreWith([customTerm('Kubernetes', 'K8s')]),
      }),
    );

    expect(required(deepSeek.calls[0], 'batch').userMessage).not.toContain('术语表');
  });
});
