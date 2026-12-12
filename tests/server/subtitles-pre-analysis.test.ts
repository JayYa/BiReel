import { describe, expect, it } from 'vitest';
import { PreAnalysisFailedError, buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, srt } from '../helpers/bilingualInput.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeDeepSeek, deepSeekFailure, preAnalysisReply, translationsReply } from '../helpers/fakeDeepSeek.js';
import { rejection, required } from '../helpers/narrow.js';

function dialogues(ass: string): string[] {
  return ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
}

function manualCues(count: number): string {
  return srt(
    ...Array.from({ length: count }, (_, idx): [string, string, string] => [
      `00:${String(idx).padStart(2, '0')}:00,000`,
      `00:${String(idx).padStart(2, '0')}:00,900`,
      `Sentence number ${idx + 1}.`,
    ]),
  );
}

describe('Pre-analysis before translation', () => {
  it('reads the whole Source Subtitle without timings first, then sends the full Video Summary with every batch', async () => {
    const summary = '一段关于可靠系统的技术讲座，讲者语气轻松。';
    const deepSeek = createFakeDeepSeek(undefined, () => preAnalysisReply(summary));

    await buildBilingualSubtitle(input({ sourceSubtitle: manualCues(65), deepSeek }));

    expect(deepSeek.requestOrder).toEqual(['preAnalysis', 'translation', 'translation', 'translation']);
    const preAnalysis = required(deepSeek.preAnalysisCalls[0], 'Pre-analysis request');
    expect(preAnalysis.userMessage).toContain('视频标题：Demo Video');
    expect(preAnalysis.subtitleText.split('\n')).toEqual(
      Array.from({ length: 65 }, (_, idx) => `Sentence number ${idx + 1}.`),
    );
    expect(preAnalysis.userMessage).not.toContain('-->');
    expect(preAnalysis.timeoutMs).toBe(120_000);
    expect(deepSeek.calls).toHaveLength(3);
    for (const call of deepSeek.calls) {
      expect(call.userMessage).toContain(`视频摘要：${summary}`);
      expect(call.timeoutMs).toBe(45_000);
    }
  });

  it('reads only the first 60,000 characters of a long Source Subtitle in a single request', async () => {
    const longLine = (idx: number) => `Line ${idx} ${'x'.repeat(990)}.`;
    const lineCount = 130;
    const sourceSubtitle = srt(
      ...Array.from({ length: lineCount }, (_, idx): [string, string, string] => {
        const start = new Date(idx * 2000).toISOString().slice(11, 23).replace('.', ',');
        const end = new Date(idx * 2000 + 1500).toISOString().slice(11, 23).replace('.', ',');
        return [start, end, longLine(idx + 1)];
      }),
    );
    const deepSeek = createFakeDeepSeek(undefined, () => preAnalysisReply('长视频摘要'));

    await buildBilingualSubtitle(input({ sourceSubtitle, deepSeek }));

    expect(deepSeek.preAnalysisCalls).toHaveLength(1);
    const analysedLines = required(deepSeek.preAnalysisCalls[0], 'Pre-analysis request').subtitleText.split('\n');
    expect(analysedLines).toEqual(Array.from({ length: 60 }, (_, idx) => longLine(idx + 1)));
    for (const call of deepSeek.calls) {
      expect(call.userMessage).toContain('视频摘要：长视频摘要');
    }
  });

  it('retries Pre-analysis like a batch, then fails the whole translation without translating anything', async () => {
    const clock = createFakeClock();
    let attempts = 0;
    const deepSeek = createFakeDeepSeek(undefined, () => {
      attempts += 1;
      if (attempts === 1) return 'not json';
      if (attempts === 2) return JSON.stringify({ summary: '' });
      throw deepSeekFailure('DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败', true);
    });

    const outcome = rejection(buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek, clock })));
    for (const delay of [600, 1200, 2400]) {
      await clock.waitForTimer(delay);
      await clock.advance(delay);
    }

    const error = await outcome;
    expect(error).toBeInstanceOf(PreAnalysisFailedError);
    expect(error).not.toHaveProperty('code');
    expect(error).toMatchObject({ message: '全文预分析失败：DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败' });
    expect(deepSeek.preAnalysisCalls).toHaveLength(4);
    expect(deepSeek.calls).toHaveLength(0);
  });

  it('fails Pre-analysis at once on an error the port marks as not retryable', async () => {
    const deepSeek = createFakeDeepSeek(undefined, () => {
      throw deepSeekFailure('DeepSeek 认证失败（HTTP 401）', false);
    });

    await expect(buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek }))).rejects.toThrow(
      '全文预分析失败：DeepSeek 认证失败（HTTP 401）',
    );
    expect(deepSeek.preAnalysisCalls).toHaveLength(1);
    expect(deepSeek.calls).toHaveLength(0);
  });

  it('stops with an AbortError when the signal fires during Pre-analysis', async () => {
    const controller = new AbortController();
    const deepSeek = createFakeDeepSeek(
      undefined,
      (call) =>
        new Promise<string>((_resolve, reject) => {
          call.signal.addEventListener('abort', () => reject(deepSeekFailure('请求已取消', false)));
          controller.abort();
        }),
    );

    await expect(
      buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek, signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(deepSeek.calls).toHaveLength(0);
  });
});

describe('Bilingual Subtitle rules for cues that need no translation', () => {
  it('tells DeepSeek how to handle sound tags, untranslatable cues, short cues, line breaks and empty replies', async () => {
    const deepSeek = createFakeDeepSeek();

    await buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek }));

    const systemMessage = required(deepSeek.calls[0], 'first batch').systemMessage;
    for (const rule of [
      '[Music]',
      '[音乐]',
      '[Applause]',
      '[掌声]',
      '(laughs)',
      '（笑）',
      '人名、数字、URL、代码、♪、emoji',
      '原样返回',
      'Yeah.',
      'So—',
      '不要求补充上下文',
      '不与相邻条目合并',
      '一行',
      '不得返回空',
      '与原文相同',
    ]) {
      expect(systemMessage).toContain(rule);
    }
  });

  it('accepts a translation identical to its source cue and writes it into the Bilingual Subtitle', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', '♪'], ['00:00:02,000', '00:00:03,000', 'Lex Fridman']),
        deepSeek: createFakeDeepSeek((call) => translationsReply(call.targetCues, (cue) => cue.text)),
      }),
    );

    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 0,0:00:01.00,0:00:02.00,ZhMain,,0,0,0,,{\\blur0.5}♪\\N{\\fs14}\\h\\N{\\rSourceSub\\blur0.5}♪',
      'Dialogue: 0,0:00:02.00,0:00:03.00,ZhMain,,0,0,0,,{\\blur0.5}Lex Fridman\\N{\\fs14}\\h\\N{\\rSourceSub\\blur0.5}Lex Fridman',
    ]);
  });

  it('still rejects an empty translation and retries the batch', async () => {
    const clock = createFakeClock();
    let attempts = 0;
    const deepSeek = createFakeDeepSeek((call) => {
      attempts += 1;
      return translationsReply(call.targetCues, (cue) => (attempts === 1 ? '' : `中文 ${cue.index}`));
    });

    const translation = buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', '♪']), deepSeek, clock }),
    );
    await clock.waitForTimer(600);
    await clock.advance(600);

    expect(dialogues((await translation).assContent)).toEqual([
      'Dialogue: 0,0:00:01.00,0:00:02.00,ZhMain,,0,0,0,,{\\blur0.5}中文 1\\N{\\fs14}\\h\\N{\\rSourceSub\\blur0.5}♪',
    ]);
    expect(attempts).toBe(2);
  });
});
