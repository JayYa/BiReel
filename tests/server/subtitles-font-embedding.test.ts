import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSubtitleFontLoader, resolveSubtitleFontDir } from '../../src/server/subtitleFontFiles.js';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { assFontsSection, fontFamilyName, fontHasCodePoint, fontTableTags } from '../helpers/assFonts.js';
import { bilingualInput as input, srt } from '../helpers/bilingualInput.js';
import { createFakeDeepSeek, translationsReply } from '../helpers/fakeDeepSeek.js';
import { required } from '../helpers/narrow.js';

function styleFontName(ass: string, style: string): string {
  const line = required(
    ass.split('\n').find((l) => l.startsWith(`Style: ${style},`)),
    `${style} style`,
  );
  return required(line.split(',')[1], `${style} font name`);
}

async function bilingualAss(translation: string): Promise<string> {
  const { assContent } = await buildBilingualSubtitle(
    input({
      sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hello there.']),
      deepSeek: createFakeDeepSeek((call) => translationsReply(call.targetCues, () => translation)),
    }),
  );
  return assContent;
}

describe('Bilingual Subtitle embedded fonts', () => {
  it.each(['truncated', 'zero height'])(
    'rejects %s font metrics before writing invalid ASS positions',
    async (fault) => {
      const request = input({ sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hello']) });
      const source = Buffer.from(request.fonts.source);
      const record = source.indexOf('OS/2');
      expect(record).toBeGreaterThan(0);
      if (fault === 'truncated') source.writeUInt32BE(76, record + 12);
      else source.writeUInt32BE(0, source.readUInt32BE(record + 8) + 74);
      await expect(buildBilingualSubtitle({ ...request, fonts: { ...request.fonts, source } })).rejects.toThrow(
        '字幕字体度量数据无效',
      );
    },
  );

  it('embeds subset fonts between the styles and the events, named as the styles ask', async () => {
    const ass = await bilingualAss('你好。');
    const sections = ass.split('\n').filter((line) => line.startsWith('['));
    expect(sections).toEqual(['[Script Info]', '[V4+ Styles]', '[Fonts]', '[Events]']);

    const fonts = assFontsSection(ass);
    expect(fonts.map((font) => font.fileName)).toEqual(['SourceHanSansCN-Bold_0.otf', 'SourceSans3-Medium_0.otf']);
    expect(fonts.map((font) => fontFamilyName(font.data))).toEqual([
      styleFontName(ass, 'ZhMain'),
      styleFontName(ass, 'SourceSub'),
    ]);
  });

  it('keeps only the glyphs the subtitle uses', async () => {
    const original = await createSubtitleFontLoader()();
    const [short] = assFontsSection(await bilingualAss('你好。'));
    const [long] = assFontsSection(await bilingualAss('这个工具可以下载视频和字幕，然后自动翻译成中英双语字幕。'));

    expect(required(short, 'short font').data.length).toBeLessThan(original.chinese.length / 100);
    expect(required(long, 'long font').data.length).toBeGreaterThan(required(short, 'short font').data.length);
  });

  it('strips unused OpenType layout and vertical metrics tables from embedded subsets', async () => {
    const fonts = assFontsSection(await bilingualAss('这个工具可以下载视频和字幕。'));
    const strippedTables = ['GSUB', 'GPOS', 'GDEF', 'BASE', 'VORG', 'vmtx', 'vhea'];
    for (const font of fonts) {
      const tags = fontTableTags(font.data);
      for (const dropped of strippedTables) {
        expect(tags).not.toContain(dropped);
      }
    }
    const sourceFont = required(fonts[1], 'source font');
    expect(sourceFont.data.length).toBeLessThan(4096);
  });

  it('includes glyphs introduced by Chinese line breaking and ASS escaping', async () => {
    const [chineseFont] = assFontsSection(await bilingualAss('使用AI{工具}'));
    const data = required(chineseFont, 'chinese font').data;

    expect(fontHasCodePoint(data, ' '.codePointAt(0) ?? 0)).toBe(true);
    expect(fontHasCodePoint(data, '｛'.codePointAt(0) ?? 0)).toBe(true);
    expect(fontHasCodePoint(data, '｝'.codePointAt(0) ?? 0)).toBe(true);
    expect(fontHasCodePoint(data, '\u00a0'.codePointAt(0) ?? 0)).toBe(true);
  });
});

describe('Subtitle font loader', () => {
  it('reads the bundled fonts once and shares them', async () => {
    const load = createSubtitleFontLoader();
    const [first, second] = await Promise.all([load(), load()]);

    expect(second).toBe(first);
    expect(first.chinese.length).toBe(
      (await fs.stat(path.join(resolveSubtitleFontDir(), 'SourceHanSansCN-Bold.otf'))).size,
    );
  });

  it('names the missing font file and retries on the next call', async () => {
    const fontDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bireel-fonts-'));
    try {
      const load = createSubtitleFontLoader(fontDir);
      await expect(load()).rejects.toThrow(`读取字幕字体失败：${path.join(fontDir, 'SourceHanSansCN-Bold.otf')}`);

      await fs.cp(resolveSubtitleFontDir(), fontDir, { recursive: true });
      await expect(load()).resolves.toHaveProperty('source');
    } finally {
      await fs.rm(fontDir, { recursive: true, force: true });
    }
  });
});
