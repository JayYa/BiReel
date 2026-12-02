import { describe, expect, it } from 'vitest';
import { NoUsableCueError, normalizeSubtitleToSrt } from '../../src/server/subtitles/index.js';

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
