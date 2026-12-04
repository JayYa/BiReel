import { describe, expect, it } from 'vitest';
import { normalizeSubtitleToSrt } from '../../src/server/subtitles/index.js';

describe('Subtitle normalization to SRT', () => {
  it('converts WebVTT with headers, NOTE/STYLE blocks, cue settings, inline timestamps, tags, and HTML entities into canonical SRT', () => {
    const rawVtt = [
      '﻿WEBVTT',
      'Kind: captions',
      'Language: en',
      '',
      'STYLE',
      '::cue { color: white; }',
      '',
      'NOTE This is a comment block',
      'that spans two lines',
      '',
      '00:01.250 --> 00:04.500 align:start position:0%',
      '<c>Hello</c><00:00:02.000><c> &amp; welcome</c>',
      'Second line &lt;test&gt;',
      '',
      '01:02:03.400 --> 01:02:05.800',
      '<v Speaker><i>Final cue &quot;ok&quot;</i></v>',
      '',
    ].join('\r\n');

    expect(normalizeSubtitleToSrt(rawVtt)).toEqual({
      kind: 'srt',
      srt: [
        '1',
        '00:00:01,250 --> 00:00:04,500',
        'Hello & welcome',
        'Second line <test>',
        '',
        '2',
        '01:02:03,400 --> 01:02:05,800',
        'Final cue "ok"',
        '',
      ].join('\n'),
    });
  });

  it('normalizes existing SRT with clean sequential numbering, multiline text, and LF line endings', () => {
    const rawSrt =
      '﻿10\r\n00:00:01,000 --> 00:00:03,000\r\n你好，世界\r\nSecond line\r\n\r\n20\r\n00:00:04,500 --> 00:00:06,200\r\n第二句\r\n';

    expect(normalizeSubtitleToSrt(rawSrt)).toEqual({
      kind: 'srt',
      srt: [
        '1',
        '00:00:01,000 --> 00:00:03,000',
        '你好，世界',
        'Second line',
        '',
        '2',
        '00:00:04,500 --> 00:00:06,200',
        '第二句',
        '',
      ].join('\n'),
    });
  });

  it('reports empty content as having no usable cue', () => {
    expect(normalizeSubtitleToSrt('')).toEqual({ kind: 'no_usable_cue' });
  });

  it('reports a WebVTT file with only headers and NOTE blocks as having no usable cue', () => {
    expect(normalizeSubtitleToSrt('WEBVTT\n\nNOTE nothing to show\n')).toEqual({ kind: 'no_usable_cue' });
  });

  it('reports unparseable content as having no usable cue', () => {
    expect(normalizeSubtitleToSrt('<html><body>Not a subtitle</body></html>')).toEqual({ kind: 'no_usable_cue' });
  });
});
