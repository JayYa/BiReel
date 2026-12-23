import { expect, it } from 'vitest';
import { renderChineseAss } from '../../src/server/subtitles/index.js';
import { bilingualInput, srt } from '../helpers/bilingualInput.js';

it.each([
  ['landscape', 1920, 1080, 66, 954],
  ['portrait', 1080, 1920, 72, 1544],
] as const)(
  'renders only Chinese text and its backplate on the %s canvas',
  async (orientation, width, height, size, y) => {
    const ass = await renderChineseAss(
      srt(['00:00:01,250', '00:00:02,500', '你好'], ['00:00:03,000', '00:00:05,000', '字幕'.repeat(30)]),
      { orientation, title: '示例', fonts: bilingualInput({}).fonts },
    );
    expect(ass).toContain(`PlayResX: ${width}\nPlayResY: ${height}`);
    expect(ass).toContain(`Style: ZhMain,Source Han Sans CN,${size},`);
    expect(ass).toContain('fontname: SourceHanSansCN-Bold_0.otf\n');
    expect(ass).not.toMatch(/SourceSub|SourceSans3/);
    expect(ass).toContain('\\1a&H40&\\p1}m 16 0 l ');
    expect(ass).toContain(`Dialogue: 1,0:00:01.25,0:00:02.50,ZhMain,,0,0,0,,{\\an8\\pos(${width / 2},${y})}你好\n`);
    expect(ass).toMatch(/字幕.*\\N.*字幕/);
  },
);
