import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, dialogues, srt } from '../helpers/bilingualInput.js';
import { createFakeDeepSeek, translationsReply } from '../helpers/fakeDeepSeek.js';
import { makeEnglishTrack } from '../helpers/lifecycleJobs.js';
import { required } from '../helpers/narrow.js';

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
    expect(plates[0]).toMatch(/\\pos\([\d.]+,904\)/);
    expect(plates[1]).toMatch(/\\pos\([\d.]+,776\)/);
    expect(plates[2]).toMatch(/\\pos\([\d.]+,904\)/);
    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 1,0:00:01.00,0:00:03.00,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}Welcome to',
      'Dialogue: 1,0:00:02.80,0:00:03.00,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Welcome to BiReel',
      'Dialogue: 1,0:00:03.00,0:00:05.00,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Welcome to BiReel',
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
      'Dialogue: 1,0:00:00.00,0:00:03.60,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}hello everyone welcome to this TypeScript tutorial.',
      'Dialogue: 1,0:00:03.60,0:00:05.40,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Today we build a server.',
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
      'Dialogue: 1,0:00:00.00,0:00:02.20,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}We are testing overlaps.',
      'Dialogue: 1,0:00:02.20,0:00:04.00,ZhMain,,0,0,0,,中文 2\\N{\\rSourceSub}Next clean line.',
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
      'Dialogue: 1,0:01:00.00,1:01:02.00,ZhMain,,0,0,0,,中文 1\\N{\\rSourceSub}Carry.',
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
      'Dialogue: 1,0:00:01.00,0:00:03.50,ZhMain,,0,0,0,,你好，｛世界｝！\\N第二行\\N{\\rSourceSub}Use ｛\\⁠an8｝ & \\⁠N literal\\NSecond ｛line｝ \\⁠h ok',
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
    expect(assContent).toContain('\\pos(960,908)}');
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

  it('keeps closing punctuation attached to the preceding token even after a space', async () => {
    const { assContent } = await buildBilingualSubtitle(
      input({
        orientation: 'portrait',
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hello']),
        deepSeek: createFakeDeepSeek((call) =>
          translationsReply(call.targetCues, () => '这是一段非常长而且刚好在末尾带空格的中文句子 。 后续内容'),
        ),
      }),
    );

    const zhLines = required(dialogues(assContent)[0]?.split('{\\rSourceSub}')[0], 'zh')
      .replace(/^.*,,/, '')
      .replace(/\\N$/, '')
      .split('\\N');
    expect(zhLines.length).toBeGreaterThan(1);
    expect(zhLines.every((line) => !/^[，。、；：？！）》」』〉】”’…—]/.test(line))).toBe(true);
  });

  it('keeps closing punctuation attached when splitting an oversize unit', async () => {
    const { assContent } = await buildBilingualSubtitle(
      input({
        orientation: 'portrait',
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hello']),
        deepSeek: createFakeDeepSeek((call) =>
          translationsReply(call.targetCues, () => '《这是一个非常长而且超过单行宽度的书名号标题》。后续内容'),
        ),
      }),
    );

    const zhLines = required(dialogues(assContent)[0]?.split('{\\rSourceSub}')[0], 'zh')
      .replace(/^.*,,/, '')
      .replace(/\\N$/, '')
      .split('\\N');
    expect(zhLines.length).toBeGreaterThan(1);
    expect(zhLines.every((line) => !/^[，。、；：？！）》」』〉】”’…—]/.test(line))).toBe(true);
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
