import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle, type BilingualSubtitleInput } from '../../src/server/subtitles/index.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeDeepSeek, deepSeekFailure, preAnalysisReply, translationsReply } from '../helpers/fakeDeepSeek.js';
import { createDeferred, makeEnglishTrack, waitForCondition } from '../helpers/lifecycleJobs.js';
import { rejection, required } from '../helpers/narrow.js';

function srt(...cues: Array<[start: string, end: string, text: string]>): string {
  return cues.map(([start, end, text], idx) => `${idx + 1}\n${start} --> ${end}\n${text}\n`).join('\n');
}

function input(overrides: Partial<BilingualSubtitleInput>): BilingualSubtitleInput {
  return {
    sourceSubtitle: '',
    subtitleTrack: makeEnglishTrack('manual'),
    videoTitle: 'Demo Video',
    deepSeek: createFakeDeepSeek(),
    clock: createFakeClock(),
    signal: new AbortController().signal,
    onProgress: () => {},
    ...overrides,
  };
}

function dialogues(ass: string): string[] {
  return ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
}

describe('Bilingual Subtitle from a Source Subtitle', () => {
  it('keeps manual subtitle cues and timings as they are, pairing each with its translation', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(
          ['00:00:01,000', '00:00:03,000', 'Welcome to'],
          ['00:00:02,800', '00:00:05,000', 'Welcome to BiReel'],
        ),
      }),
    );

    expect(result.totalCues).toBe(2);
    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 0,0:00:01.00,0:00:03.00,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}Welcome to',
      'Dialogue: 0,0:00:02.80,0:00:05.00,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Welcome to BiReel',
    ]);
  });
});

describe('Bilingual Subtitle preprocessing by Subtitle Origin', () => {
  it('deduplicates rolling auto captions and drops their transition frames', async () => {
    const rollingAutoVtt = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:01.800',
      'hello everyone welcome to',
      '',
      '00:00:01.790 --> 00:00:01.800',
      'hello everyone welcome to',
      '',
      '00:00:01.800 --> 00:00:03.600',
      'hello everyone welcome to',
      'this TypeScript tutorial.',
      '',
      '00:00:03.590 --> 00:00:03.600',
      'this TypeScript tutorial.',
      '',
      '00:00:03.600 --> 00:00:05.400',
      'this TypeScript tutorial.',
      'Today we build a server.',
      '',
    ].join('\n');

    const result = await buildBilingualSubtitle(
      input({ sourceSubtitle: rollingAutoVtt, subtitleTrack: makeEnglishTrack('auto') }),
    );

    expect(result.totalCues).toBe(2);
    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 0,0:00:00.00,0:00:03.60,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}hello everyone welcome to this TypeScript tutorial.',
      'Dialogue: 0,0:00:03.60,0:00:05.40,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Today we build a server.',
    ]);
  });

  it('collapses incremental prefix growth and fixes overlapping timestamps in auto captions', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(
          ['00:00:00,000', '00:00:00,900', 'We are'],
          ['00:00:00,700', '00:00:01,600', 'We are testing'],
          ['00:00:01,400', '00:00:02,500', 'We are testing overlaps.'],
          ['00:00:02,200', '00:00:04,000', 'Next clean line.'],
        ),
        subtitleTrack: makeEnglishTrack('auto'),
      }),
    );

    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 0,0:00:00.00,0:00:02.20,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}We are testing overlaps.',
      'Dialogue: 0,0:00:02.20,0:00:04.00,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Next clean line.',
    ]);
  });

  it('does not merge auto fragments across silence gaps or beyond the duration limit', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(
          ['00:00:00,000', '00:00:02,000', 'First thought without period'],
          ['00:00:03,500', '00:00:05,500', 'second thought after pause'],
          ['00:00:05,600', '00:00:12,000', 'and a very long continuation segment'],
        ),
        subtitleTrack: makeEnglishTrack('auto'),
      }),
    );

    expect(result.totalCues).toBe(3);
  });
});

describe('Bilingual Subtitle ASS rendering', () => {
  it('carries centiseconds over into seconds, minutes and hours', async () => {
    const result = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:59,999', '01:01:01,995', 'Carry.']) }),
    );

    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 0,0:01:00.00,1:01:02.00,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}Carry.',
    ]);
  });

  it('escapes override braces and backslashes and turns line breaks into \\N', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(['00:00:01,000', '00:00:03,500', 'Use {\\an8} & \\N literal\nSecond {line} \\h ok']),
        deepSeek: createFakeDeepSeek((call) => translationsReply(call.targetCues, () => '你好，{世界}！\n第二行')),
      }),
    );

    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 0,0:00:01.00,0:00:03.50,ZhMain,,0,0,0,,你好，｛世界｝！\\N第二行\\N{\\rSourceSub}Use ｛\\⁠an8｝ & \\⁠N literal\\NSecond ｛line｝ \\⁠h ok',
    ]);
  });

  it('titles the script with the video and styles Chinese large white above the smaller pale source line', async () => {
    const { assContent } = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hi.']) }),
    );

    expect(assContent).toContain('[Script Info]');
    expect(assContent).toContain('Title: Demo Video');
    expect(assContent).toContain('PlayResX: 1920');
    expect(assContent).toContain('PlayResY: 1080');
    expect(assContent).toContain('[V4+ Styles]');
    expect(assContent).toContain('[Events]');

    const lines = assContent.split('\n');
    const zhFields = required(
      lines.find((line) => line.startsWith('Style: ZhMain,')),
      'ZhMain style',
    ).split(',');
    const sourceFields = required(
      lines.find((line) => line.startsWith('Style: SourceSub,')),
      'SourceSub style',
    ).split(',');
    expect(Number(zhFields[2])).toBeGreaterThan(Number(sourceFields[2]));
    expect(zhFields[3]).toBe('&H00FFFFFF');
    expect(zhFields[5]).toBe('&H00000000');
    expect(sourceFields[3]).not.toBe('&H00FFFFFF');
    expect(sourceFields[5]).toBe('&H00000000');
  });
});

function manualCues(count: number): string {
  return srt(
    ...Array.from({ length: count }, (_, idx): [string, string, string] => [
      `00:${String(idx).padStart(2, '0')}:00,000`,
      `00:${String(idx).padStart(2, '0')}:00,900`,
      `Sentence number ${idx + 1}.`,
    ]),
  );
}

describe('Bilingual Subtitle translation through the DeepSeek port', () => {
  it('translates in batches of 20 with three cues of context on each side, reporting progress from 0/N', async () => {
    const deepSeek = createFakeDeepSeek();
    const progress: Array<{ phase: string; completedCues: number; totalCues: number }> = [];

    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: manualCues(45),
        deepSeek,
        onProgress: (update) => progress.push({ ...update }),
      }),
    );

    expect(result.totalCues).toBe(45);
    expect(deepSeek.calls.map((call) => call.targetCues.map((cue) => cue.index))).toEqual([
      Array.from({ length: 20 }, (_, idx) => idx + 1),
      Array.from({ length: 20 }, (_, idx) => idx + 21),
      Array.from({ length: 5 }, (_, idx) => idx + 41),
    ]);
    const secondBatch = required(deepSeek.calls[1], 'second batch').userMessage;
    expect(secondBatch).toContain('源字幕语言：英语 (en) (en)');
    expect(secondBatch).toContain('视频标题：Demo Video');
    for (const context of [18, 19, 20, 41, 42, 43]) {
      expect(secondBatch).toContain(`[${context}] Sentence number ${context}.`);
    }
    expect(secondBatch).not.toContain('[17] ');
    expect(secondBatch).not.toContain('[44] ');
    expect(deepSeek.calls.every((call) => call.timeoutMs === 45_000)).toBe(true);
    expect(progress.slice(0, 2)).toEqual([
      { phase: 'preAnalyzing', completedCues: 0, totalCues: 45 },
      { phase: 'translating', completedCues: 0, totalCues: 45 },
    ]);
    expect(progress.at(-1)).toEqual({ phase: 'translating', completedCues: 45, totalCues: 45 });
    expect(dialogues(result.assContent)[44]).toContain('中文 45\\N{\\rSourceSub}Sentence number 45.');
  });

  it('keeps at most three batches in flight at once', async () => {
    const release = createDeferred();
    const deepSeek = createFakeDeepSeek(async (call) => {
      await release.promise;
      return translationsReply(call.targetCues);
    });

    const translation = buildBilingualSubtitle(input({ sourceSubtitle: manualCues(61), deepSeek }));
    await waitForCondition(() => deepSeek.calls.length === 3);
    await new Promise((resolve) => setImmediate(resolve));
    expect(deepSeek.calls).toHaveLength(3);

    release.resolve();
    expect((await translation).totalCues).toBe(61);
    expect(deepSeek.calls).toHaveLength(4);
  });

  it('retries a failed batch after 600 ms then 1200 ms until it succeeds', async () => {
    const clock = createFakeClock();
    let attempts = 0;
    const deepSeek = createFakeDeepSeek((call) => {
      attempts += 1;
      if (attempts === 1) {
        throw deepSeekFailure('DeepSeek 请求过于频繁', true);
      }
      if (attempts === 2) {
        return 'not json';
      }
      return translationsReply(call.targetCues);
    });

    const translation = buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek, clock }));

    await clock.waitForTimer(600);
    expect(attempts).toBe(1);
    await clock.advance(600);
    await clock.waitForTimer(1200);
    expect(attempts).toBe(2);
    await clock.advance(1200);

    expect((await translation).totalCues).toBe(2);
    expect(attempts).toBe(3);
  });

  it('fails with the last error once three retries are used up', async () => {
    const clock = createFakeClock();
    const deepSeek = createFakeDeepSeek(() => {
      throw deepSeekFailure('DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败', true);
    });

    const outcome = rejection(buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek, clock })));
    for (const delay of [600, 1200, 2400]) {
      await clock.waitForTimer(delay);
      await clock.advance(delay);
    }

    expect(await outcome).toMatchObject({ message: 'DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败' });
    expect(deepSeek.calls).toHaveLength(4);
  });

  it('fails at once on an error the port marks as not retryable', async () => {
    const deepSeek = createFakeDeepSeek(() => {
      throw deepSeekFailure('DeepSeek 认证失败（HTTP 401）', false);
    });

    await expect(buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek }))).rejects.toThrow(
      'DeepSeek 认证失败（HTTP 401）',
    );
    expect(deepSeek.calls).toHaveLength(1);
  });

  it('fails at once on an error that is not a DeepSeek port failure, whatever fields it carries', async () => {
    const deepSeek = createFakeDeepSeek(() => {
      throw Object.assign(new TypeError('adapter bug'), { retryable: true });
    });

    await expect(buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek }))).rejects.toThrow(
      'adapter bug',
    );
    expect(deepSeek.calls).toHaveLength(1);
  });

  it('stops with an AbortError when the signal fires mid-request', async () => {
    const controller = new AbortController();
    const deepSeek = createFakeDeepSeek(
      (call) =>
        new Promise<string>((_resolve, reject) => {
          call.signal.addEventListener('abort', () => reject(deepSeekFailure('请求已取消', false)));
          controller.abort();
        }),
    );

    await expect(
      buildBilingualSubtitle(input({ sourceSubtitle: manualCues(2), deepSeek, signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Pre-analysis before translation', () => {
  it('reads the whole Source Subtitle without timings first, then sends the full Video Summary with every batch', async () => {
    const summary = '一段关于可靠系统的技术讲座，讲者语气轻松。';
    const deepSeek = createFakeDeepSeek(undefined, () => preAnalysisReply(summary));

    await buildBilingualSubtitle(input({ sourceSubtitle: manualCues(45), deepSeek }));

    expect(deepSeek.requestOrder).toEqual(['preAnalysis', 'translation', 'translation', 'translation']);
    const preAnalysis = required(deepSeek.preAnalysisCalls[0], 'Pre-analysis request');
    expect(preAnalysis.userMessage).toContain('视频标题：Demo Video');
    expect(preAnalysis.subtitleText.split('\n')).toEqual(
      Array.from({ length: 45 }, (_, idx) => `Sentence number ${idx + 1}.`),
    );
    expect(preAnalysis.userMessage).not.toContain('-->');
    expect(preAnalysis.timeoutMs).toBe(120_000);
    expect(deepSeek.calls).toHaveLength(3);
    for (const call of deepSeek.calls) {
      expect(call.userMessage).toContain(`视频摘要：${summary}`);
      expect(call.timeoutMs).toBe(45_000);
    }
  });

  it('splits subtitle text over 60,000 characters into segments analysed at once, taking the Video Summary from the first', async () => {
    const longLine = (idx: number) => `Line ${idx} ${'x'.repeat(990)}.`;
    const lineCount = 130;
    const sourceSubtitle = srt(
      ...Array.from({ length: lineCount }, (_, idx): [string, string, string] => {
        const start = new Date(idx * 2000).toISOString().slice(11, 23).replace('.', ',');
        const end = new Date(idx * 2000 + 1500).toISOString().slice(11, 23).replace('.', ',');
        return [start, end, longLine(idx + 1)];
      }),
    );
    const bothSegmentsAsked = createDeferred();
    const deepSeek = createFakeDeepSeek(undefined, async (call) => {
      if (call.subtitleText.startsWith('Line 1 ')) {
        await bothSegmentsAsked.promise;
        return preAnalysisReply('第一段摘要');
      }
      return preAnalysisReply('后续段摘要');
    });

    const translation = buildBilingualSubtitle(input({ sourceSubtitle, deepSeek }));
    await waitForCondition(() => deepSeek.preAnalysisCalls.length === 3, 2000);
    bothSegmentsAsked.resolve();
    await translation;

    const segments = deepSeek.preAnalysisCalls.map((call) => call.subtitleText);
    for (const segment of segments) {
      expect(segment.length).toBeLessThanOrEqual(60_000);
    }
    expect(segments.join('\n').split('\n')).toEqual(Array.from({ length: lineCount }, (_, idx) => longLine(idx + 1)));
    expect(deepSeek.calls.length).toBeGreaterThan(0);
    for (const call of deepSeek.calls) {
      expect(call.userMessage).toContain('视频摘要：第一段摘要');
      expect(call.userMessage).not.toContain('后续段摘要');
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

    expect(await outcome).toMatchObject({
      message: '全文预分析失败：DeepSeek 服务暂时异常（HTTP 503），已自动重试仍失败',
    });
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
      'Dialogue: 0,0:00:01.00,0:00:02.00,ZhMain,,0,0,0,,♪\\N{\\rSourceSub}♪',
      'Dialogue: 0,0:00:02.00,0:00:03.00,ZhMain,,0,0,0,,Lex Fridman\\N{\\rSourceSub}Lex Fridman',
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
      'Dialogue: 0,0:00:01.00,0:00:02.00,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}♪',
    ]);
    expect(attempts).toBe(2);
  });
});
