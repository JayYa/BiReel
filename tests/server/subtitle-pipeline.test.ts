import { describe, expect, it } from 'vitest';
import {
  escapeAssText,
  formatAssTimestamp,
  NoUsableCueError,
  normalizeSubtitleToSrt,
  parseSubtitleCues,
  preprocessSubtitleCues,
  renderBilingualAss,
} from '../../src/server/subtitlePipeline.js';
import { required } from '../helpers/narrow.js';

describe('Subtitle parser (.vtt and .srt)', () => {
  it('parses WebVTT with headers, NOTE/STYLE blocks, inline word timestamps, tags, and HTML entities', () => {
    const rawVtt = [
      '\uFEFFWEBVTT',
      'Kind: captions',
      'Language: en',
      '',
      'STYLE',
      '::cue { color: white; }',
      '',
      'NOTE auto-generated captions',
      '',
      '00:01.250 --> 00:04.500 align:start position:0%',
      '<c>Hello</c><00:00:02.100><c> &amp; welcome</c>',
      'Second line &lt;demo&gt;',
      '',
      '01:02:03.400 --> 01:02:05.800',
      '<v Speaker><i>Final cue &quot;ok&quot;</i></v>',
      '',
    ].join('\r\n');

    const cues = parseSubtitleCues(rawVtt);
    expect(cues).toEqual([
      {
        index: 1,
        startMs: 1250,
        endMs: 4500,
        text: 'Hello & welcome\nSecond line <demo>',
      },
      {
        index: 2,
        startMs: 3723400,
        endMs: 3725800,
        text: 'Final cue "ok"',
      },
    ]);
  });

  it('parses standard SRT preserving cue timings and multiline text', () => {
    const rawSrt = [
      '1',
      '00:00:00,500 --> 00:00:02,000',
      'First line',
      'Second line',
      '',
      '2',
      '00:00:03,100 --> 00:00:05,750',
      'Next sentence.',
      '',
    ].join('\n');

    const cues = parseSubtitleCues(rawSrt);
    expect(cues).toEqual([
      { index: 1, startMs: 500, endMs: 2000, text: 'First line\nSecond line' },
      { index: 2, startMs: 3100, endMs: 5750, text: 'Next sentence.' },
    ]);
  });
});

describe('SubtitleOrigin-aware preprocessor', () => {
  it('preserves manual subtitle cues, timings, and text untouched', () => {
    const rawSrt = [
      '1',
      '00:00:01,000 --> 00:00:03,000',
      'Welcome to',
      '',
      '2',
      '00:00:02,800 --> 00:00:05,000',
      'Welcome to BiReel',
      '',
    ].join('\n');

    const parsed = parseSubtitleCues(rawSrt);
    const processed = preprocessSubtitleCues(parsed, 'manual');

    expect(processed).toEqual([
      { index: 1, startMs: 1000, endMs: 3000, text: 'Welcome to' },
      { index: 2, startMs: 2800, endMs: 5000, text: 'Welcome to BiReel' },
    ]);
  });

  it('deduplicates YouTube auto-generated rolling two-line captions and drops transition frames', () => {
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

    const processed = preprocessSubtitleCues(parseSubtitleCues(rollingAutoVtt), 'auto');

    expect(processed).toEqual([
      {
        index: 1,
        startMs: 0,
        endMs: 3600,
        text: 'hello everyone welcome to this TypeScript tutorial.',
      },
      {
        index: 2,
        startMs: 3600,
        endMs: 5400,
        text: 'Today we build a server.',
      },
    ]);
  });

  it('fixes overlapping timestamps and collapses incremental prefix growth in auto captions', () => {
    const incremental = [
      { index: 1, startMs: 0, endMs: 900, text: 'We are' },
      { index: 2, startMs: 700, endMs: 1600, text: 'We are testing' },
      { index: 3, startMs: 1400, endMs: 2500, text: 'We are testing overlaps.' },
      { index: 4, startMs: 2200, endMs: 4000, text: 'Next clean line.' },
    ];

    const processed = preprocessSubtitleCues(incremental, 'auto');
    expect(processed).toHaveLength(2);
    const first = required(processed[0], 'first cue');
    const second = required(processed[1], 'second cue');
    expect(first.text).toBe('We are testing overlaps.');
    expect(second.text).toBe('Next clean line.');
    expect(first.endMs).toBeLessThanOrEqual(second.startMs);
    expect(first.startMs).toBeLessThan(first.endMs);
    expect(second.startMs).toBeLessThan(second.endMs);
  });

  it('does not merge auto fragments across silence gaps or beyond duration/length limits', () => {
    const fragmented = [
      { index: 1, startMs: 0, endMs: 2000, text: 'First thought without period' },
      { index: 2, startMs: 3500, endMs: 5500, text: 'second thought after pause' },
      { index: 3, startMs: 5600, endMs: 12000, text: 'and a very long continuation segment' },
    ];

    const processed = preprocessSubtitleCues(fragmented, 'auto');
    expect(processed.map((c) => c.text)).toEqual([
      'First thought without period',
      'second thought after pause',
      'and a very long continuation segment',
    ]);
  });
});

describe('Bilingual ASS renderer & special character escaping', () => {
  it('formats ASS timestamps accurately including centisecond carry-over at .999s', () => {
    expect(formatAssTimestamp(0)).toBe('0:00:00.00');
    expect(formatAssTimestamp(1250)).toBe('0:00:01.25');
    expect(formatAssTimestamp(3661995)).toBe('1:01:02.00');
    expect(formatAssTimestamp(59999)).toBe('0:01:00.00');
  });

  it('escapes ASS override braces and literal backslash sequences while converting newlines to \\N', () => {
    const escaped = escapeAssText('Use {\\an8} & \\N literal\nSecond {line} \\h ok');
    expect(escaped).not.toContain('{\\an8}');
    expect(escaped).not.toContain('{line}');
    expect(escaped).toContain('\\NSecond');
    expect(escaped).not.toMatch(/& \\N literal/);
    expect(escaped).not.toMatch(/\\h ok/);
  });

  it('renders a valid bilingual .ass script with Chinese large white on top, source small pale on bottom, and black outline', () => {
    const ass = renderBilingualAss(
      [
        {
          index: 1,
          startMs: 1000,
          endMs: 3500,
          text: 'Hello, {world}!',
          translation: '你好，{世界}！',
        },
        {
          index: 2,
          startMs: 4000,
          endMs: 6250,
          text: 'Line A\nLine B',
          translation: '第一行\n第二行',
        },
      ],
      { title: 'Demo Video' },
    );

    expect(ass).toContain('[Script Info]');
    expect(ass).toContain('Title: Demo Video');
    expect(ass).toContain('PlayResX: 1920');
    expect(ass).toContain('PlayResY: 1080');
    expect(ass).toContain('[V4+ Styles]');
    expect(ass).toContain('[Events]');

    const zhStyleLine = ass.split('\n').find((line) => line.startsWith('Style: ZhMain,'));
    const sourceStyleLine = ass.split('\n').find((line) => line.startsWith('Style: SourceSub,'));
    expect(zhStyleLine).toBeTruthy();
    expect(sourceStyleLine).toBeTruthy();

    const zhFields = (zhStyleLine ?? '').split(',');
    const sourceFields = (sourceStyleLine ?? '').split(',');
    const zhFontSize = Number(zhFields[2]);
    const sourceFontSize = Number(sourceFields[2]);
    expect(zhFontSize).toBeGreaterThan(sourceFontSize);
    expect(zhFields[3]).toBe('&H00FFFFFF');
    expect(zhFields[5]).toBe('&H00000000');
    expect(sourceFields[3]).not.toBe('&H00FFFFFF');
    expect(sourceFields[5]).toBe('&H00000000');

    const dialogues = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    expect(dialogues).toHaveLength(2);
    expect(dialogues[0]).toBe(
      'Dialogue: 0,0:00:01.00,0:00:03.50,ZhMain,,0,0,0,,你好，｛世界｝！\\N{\\rSourceSub}Hello, ｛world｝!',
    );
    expect(dialogues[1]).toBe(
      'Dialogue: 0,0:00:04.00,0:00:06.25,ZhMain,,0,0,0,,第一行\\N第二行\\N{\\rSourceSub}Line A\\NLine B',
    );
  });
});

describe('Subtitle normalization to SRT', () => {
  it('reports a subtitle with no usable cue as a NoUsableCueError so callers can tell it from other failures', () => {
    let thrown: unknown;
    try {
      normalizeSubtitleToSrt('WEBVTT\n\nNOTE nothing to show\n');
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(NoUsableCueError);
  });

  it('converts WebVTT with headers, NOTE blocks, cue settings, inline timestamps, and HTML entities into canonical SRT', () => {
    const rawVtt = [
      '\uFEFFWEBVTT',
      'Kind: captions',
      'Language: en',
      '',
      'NOTE This is a comment block',
      'that spans two lines',
      '',
      '00:01.250 --> 00:04.500 align:start position:0%',
      '<c>Hello</c><00:00:02.000><c> &amp; welcome</c>',
      'Second line &lt;test&gt;',
      '',
      '01:02:03.400 --> 01:02:05.800',
      '<i>Final cue</i>',
      '',
    ].join('\r\n');

    const srt = normalizeSubtitleToSrt(rawVtt);
    expect(srt).toBe(
      [
        '1',
        '00:00:01,250 --> 00:00:04,500',
        'Hello & welcome',
        'Second line <test>',
        '',
        '2',
        '01:02:03,400 --> 01:02:05,800',
        'Final cue',
        '',
      ].join('\n'),
    );
  });

  it('normalizes existing SRT files with clean sequential numbering and LF line endings', () => {
    const rawSrt =
      '\uFEFF10\r\n00:00:01,000 --> 00:00:03,000\r\n你好，世界\r\n\r\n20\r\n00:00:04,500 --> 00:00:06,200\r\n第二句\r\n';
    expect(normalizeSubtitleToSrt(rawSrt)).toBe(
      ['1', '00:00:01,000 --> 00:00:03,000', '你好，世界', '', '2', '00:00:04,500 --> 00:00:06,200', '第二句', ''].join(
        '\n',
      ),
    );
  });
});
