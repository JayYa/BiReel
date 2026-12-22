import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, dialogues, manualCues, srt } from '../helpers/bilingualInput.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeDeepSeek, deepSeekFailure, translationsReply } from '../helpers/fakeDeepSeek.js';
import { createDeferred, makeEnglishTrack, waitForCondition } from '../helpers/lifecycleJobs.js';
import { rejection, required } from '../helpers/narrow.js';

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
    const plates = result.assContent.split('\n').filter((line) => line.startsWith('Dialogue: 0,'));
    expect(plates).toHaveLength(3);
    expect(plates[0]).toMatch(/\\pos\([\d.]+,870\)/);
    expect(plates[1]).toMatch(/\\pos\([\d.]+,7[01]\d\)/);
    expect(plates[2]).toMatch(/\\pos\([\d.]+,870\)/);
    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 1,0:00:01.00,0:00:03.00,ZhMain,,0,0,0,,中文 1\\N{\\fs10}\\h\\N{\\rSourceSub}Welcome to',
      'Dialogue: 1,0:00:02.80,0:00:03.00,ZhMain,,0,0,0,,中文 2\\N{\\fs10}\\h\\N{\\rSourceSub}Welcome to BiReel',
      'Dialogue: 1,0:00:03.00,0:00:05.00,ZhMain,,0,0,0,,中文 2\\N{\\fs10}\\h\\N{\\rSourceSub}Welcome to BiReel',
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
      'Dialogue: 1,0:00:00.00,0:00:03.60,ZhMain,,0,0,0,,中文 1\\N{\\fs10}\\h\\N{\\rSourceSub}hello everyone welcome to this TypeScript tutorial.',
      'Dialogue: 1,0:00:03.60,0:00:05.40,ZhMain,,0,0,0,,中文 2\\N{\\fs10}\\h\\N{\\rSourceSub}Today we build a server.',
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
      'Dialogue: 1,0:00:00.00,0:00:02.20,ZhMain,,0,0,0,,中文 1\\N{\\fs10}\\h\\N{\\rSourceSub}We are testing overlaps.',
      'Dialogue: 1,0:00:02.20,0:00:04.00,ZhMain,,0,0,0,,中文 2\\N{\\fs10}\\h\\N{\\rSourceSub}Next clean line.',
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

  it('re-segments rolling auto Source Subtitle cues at internal sentence boundaries without breaking versions or abbreviations', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(
          ['00:00:00,080', '00:00:04,720', 'OpenAI is back for real this time. This'],
          ['00:00:02,720', '00:00:06,160', 'is not another flub. Dr. Smith tested'],
          ['00:00:04,720', '00:00:08,240', '6.3 Astra on soyv.link/workos. It works.'],
        ),
        subtitleTrack: makeEnglishTrack('auto'),
      }),
    );

    const sources = dialogues(result.assContent).map((line) =>
      required(line.split('{\\rSourceSub}')[1], 'source text'),
    );
    expect(sources).toEqual([
      'OpenAI is back for real this time.',
      'This is not another flub.',
      'Dr. Smith tested 6.3 Astra on soyv.link/workos.',
      'It works.',
    ]);
  });

  it('absorbs a short sentence-ending tail word instead of stranding it as a standalone cue', async () => {
    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(
          ['00:01:00,960', '00:01:06,240', 'This is running at a locked 60fps on my'],
          ['00:01:03,520', '00:01:09,240', 'MacBook and could on my 5K display as'],
          ['00:01:06,240', '00:01:09,240', 'well.'],
        ),
        subtitleTrack: makeEnglishTrack('auto'),
      }),
    );

    const sources = dialogues(result.assContent).map((line) =>
      required(line.split('{\\rSourceSub}')[1], 'source text'),
    );
    expect(sources).toEqual(['This is running at a locked 60fps on my MacBook and could on my 5K display as well.']);
  });
});

describe('Bilingual Subtitle ASS rendering', () => {
  it('carries centiseconds over into seconds, minutes and hours', async () => {
    const result = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:59,999', '01:01:01,995', 'Carry.']) }),
    );

    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 1,0:01:00.00,1:01:02.00,ZhMain,,0,0,0,,中文 1\\N{\\fs10}\\h\\N{\\rSourceSub}Carry.',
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
      'Dialogue: 1,0:00:01.00,0:00:03.50,ZhMain,,0,0,0,,你好，｛世界｝！\\N第二行\\N{\\fs10}\\h\\N{\\rSourceSub}Use ｛\\⁠an8｝ & \\⁠N literal\\NSecond ｛line｝ \\⁠h ok',
    ]);
  });

  it('puts one rounded translucent black Subtitle Backplate behind both languages', async () => {
    const { assContent } = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hello']) }),
    );
    const plate = assContent.split('\n').filter((line) => line.startsWith('Dialogue: 0,') && line.includes('\\p1'));
    expect(plate).toHaveLength(1);
    expect(plate[0]).toContain('\\1c&H000000&\\1a&H40&');
    expect(plate[0]).toContain(' b ');
    expect(assContent).not.toContain('\\blur');
    expect(assContent).not.toContain('\\fsc');
    expect(assContent).toContain('\\pos(960,886)}');
  });

  it('ignores overlaps that disappear at ASS timestamp precision', async () => {
    const { assContent } = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,004', 'First'], ['00:00:02,002', '00:00:04,000', 'Second']),
      }),
    );
    expect(assContent).not.toContain('0:00:02.00,0:00:02.00');
    expect(dialogues(assContent)).toHaveLength(2);
  });

  async function portraitSource(text: string) {
    const { assContent } = await buildBilingualSubtitle(
      input({ orientation: 'portrait', sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', text]) }),
    );
    return required(dialogues(assContent)[0]?.split('{\\rSourceSub}')[1], 'source').split('\\N');
  }

  it('keeps calls and subscripts intact when they fit a line', async () => {
    for (const token of ['console.log(result)', 'arr[0]']) {
      const lines = await portraitSource(
        'You can call ' + token + ' right now to inspect all the output values clearly',
      );
      expect(lines.some((line) => line.includes(token))).toBe(true);
    }
  });
  it('breaks code and paths at separators and balances long unbroken runs', async () => {
    const chain = 'window.navigator.clipboard.writeText.prototype.constructor.toString.call';
    const path = 'C:\\Users\\Developer\\Projects\\BiReel\\Subtitles\\Renderer\\VeryLongDirectoryName\\file.ts';
    expect((await portraitSource(chain))[0]).toMatch(/\.$/);
    const parts = await portraitSource(path);
    expect(parts[0]).toMatch(/\\\u2060$/);
    expect(parts.join('').replaceAll('\u2060', '')).toBe(path);
    const word = await portraitSource('abcdefghij'.repeat(6));
    expect(word).toHaveLength(2);
    expect(Math.abs(required(word[0], 'first').length - required(word[1], 'second').length)).toBeLessThan(5);
  });

  it('wraps a long portrait URL without losing characters', async () => {
    const url = 'https://example.com/' + 'W'.repeat(90);
    const { assContent } = await buildBilingualSubtitle(
      input({ orientation: 'portrait', sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', url]) }),
    );
    const source = required(dialogues(assContent)[0]?.split('{\\rSourceSub}')[1], 'source');
    expect(source.split('\\N').length).toBeGreaterThan(3);
    expect(source.replaceAll('\\N', '')).toBe(url);
  });

  it('rewraps a tall paragraph to keep the largest readable type', async () => {
    const source = 'W'.repeat(1800);
    const { assContent } = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', source]) }),
    );
    const text = required(
      assContent.split('\n').find((line) => line.startsWith('Dialogue: 1,')),
      'text',
    );
    const size = Number(text.match(/\\rSourceSub\\fs([\d.]+)/)?.[1]);
    expect(size).toBeGreaterThan(33);
    expect(size).toBeLessThan(46);
    expect(text.replaceAll('\\N', '')).toContain(source);
  });

  it('reduces both sizes only when a tall cue would leave the canvas', async () => {
    const source = Array.from({ length: 25 }, (_, i) => 'Line ' + i).join('\n');
    const { assContent } = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', source]) }),
    );
    const text = assContent.split('\n').find((line) => line.startsWith('Dialogue: 1,'));
    expect(text).toMatch(/\\pos\(960,[\d.]+\)\\fs[1-5]\d/);
    expect(text).toMatch(/\\rSourceSub\\fs[1-3]\d/);
    expect(text).toContain('Line 24');
    expect(assContent).toMatch(/\\an7\\pos\([\d.]+,0(?:\.\d+)?\)\\bord0/);
    expect(assContent).not.toContain('\\fsc');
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

  it('lays out portrait videos on a portrait canvas with a raised bottom margin', async () => {
    const { assContent } = await buildBilingualSubtitle(
      input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hi.']), orientation: 'portrait' }),
    );

    expect(assContent).toContain('PlayResX: 1080');
    expect(assContent).toContain('PlayResY: 1920');
    const zhFields = required(
      assContent.split('\n').find((line) => line.startsWith('Style: ZhMain,')),
      'ZhMain style',
    ).split(',');
    const [marginL, marginR, marginV] = zhFields.slice(19, 22).map(Number);
    expect(marginL).toBeGreaterThan(0);
    expect(marginR).toBe(marginL);
    expect(marginV).toBeGreaterThan(1920 * 0.1);
  });
});

describe('Bilingual Subtitle translation through the DeepSeek port', () => {
  it('translates in batches of 30 with three cues of context on each side, reporting progress from 0/N', async () => {
    const deepSeek = createFakeDeepSeek();
    const progress: Array<{ phase: string; completedCues: number; totalCues: number }> = [];

    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: manualCues(65),
        deepSeek,
        onProgress: (update) => progress.push({ ...update }),
      }),
    );

    expect(result.totalCues).toBe(65);
    expect(deepSeek.calls.map((call) => call.targetCues.map((cue) => cue.index))).toEqual([
      Array.from({ length: 30 }, (_, idx) => idx + 1),
      Array.from({ length: 30 }, (_, idx) => idx + 31),
      Array.from({ length: 5 }, (_, idx) => idx + 61),
    ]);
    const secondBatch = required(deepSeek.calls[1], 'second batch').userMessage;
    expect(secondBatch).toContain('源字幕语言：英语 (en) (en)');
    expect(secondBatch).toContain('视频标题：Demo Video');
    for (const context of [28, 29, 30, 61, 62, 63]) {
      expect(secondBatch).toContain(`[${context}] Sentence number ${context}.`);
    }
    expect(secondBatch).not.toContain('[27] ');
    expect(secondBatch).not.toContain('[64] ');
    expect(deepSeek.calls.every((call) => call.timeoutMs === 45_000)).toBe(true);
    expect(progress.slice(0, 2)).toEqual([
      { phase: 'preAnalyzing', completedCues: 0, totalCues: 65 },
      { phase: 'translating', completedCues: 0, totalCues: 65 },
    ]);
    expect(progress.at(-1)).toEqual({ phase: 'translating', completedCues: 65, totalCues: 65 });
    expect(dialogues(result.assContent)[64]).toContain('中文 65\\N{\\fs10}\\h\\N{\\rSourceSub}Sentence number 65.');
  });

  it('keeps at most three batches in flight at once', async () => {
    const release = createDeferred();
    const deepSeek = createFakeDeepSeek(async (call) => {
      await release.promise;
      return translationsReply(call.targetCues);
    });

    const translation = buildBilingualSubtitle(input({ sourceSubtitle: manualCues(91), deepSeek }));
    await waitForCondition(() => deepSeek.calls.length === 3);
    await new Promise((resolve) => setImmediate(resolve));
    expect(deepSeek.calls).toHaveLength(3);

    release.resolve();
    expect((await translation).totalCues).toBe(91);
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
