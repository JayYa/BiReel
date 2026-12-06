import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, srt } from '../helpers/bilingualInput.js';
import { createFakeDeepSeek, translationsReply } from '../helpers/fakeDeepSeek.js';
import { required } from '../helpers/narrow.js';

function dialogues(ass: string): string[] {
  return ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
}

describe('Bilingual Subtitle Chinese line breaking', () => {
  async function chineseLines(translation: string, orientation: 'landscape' | 'portrait'): Promise<string[]> {
    const { assContent } = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Hello there.']),
        orientation,
        deepSeek: createFakeDeepSeek((call) => translationsReply(call.targetCues, () => translation)),
      }),
    );
    const [dialogue] = dialogues(assContent);
    const text = required(dialogue, 'dialogue').split('ZhMain,,0,0,0,,{\\blur0.5}')[1];
    const chinese = required(required(text, 'dialogue text').split('\\N{\\fs')[0], 'Chinese line');
    return chinese.split('\\N');
  }

  it('keeps a translation that fits the canvas on one line', async () => {
    expect(await chineseLines('这其实相当重要。', 'portrait')).toEqual(['这其实相当重要。']);
  });

  it('breaks a long translation at punctuation instead of letting it run off the canvas', async () => {
    expect(await chineseLines('任天堂悄悄发布了一则关于《时之笛》重制版的重大消息，', 'landscape')).toEqual([
      '任天堂悄悄发布了一则关于',
      '《时之笛》重制版的重大消息，',
    ]);
    expect(await chineseLines('它被设计为Switch 2独占，这意味着它将以完整的', 'portrait')).toEqual([
      '它被设计为Switch 2独占，',
      '这意味着它将以完整的',
    ]);
  });

  it('fits a portrait line into the narrow canvas without splitting words or stranding punctuation', async () => {
    const translation = '任天堂悄悄发布了一则关于《时之笛》重制版的重大消息，Switch 2底座模式支持HDR输出。';
    const lines = await chineseLines(translation, 'portrait');

    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join('').replaceAll(' ', '')).toBe(translation.replaceAll(' ', ''));
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(13);
      expect(line).not.toMatch(/^[，。》]|《$/);
    }
    expect(lines.some((line) => line.includes('Switch'))).toBe(true);
    expect(lines.some((line) => line.includes('HDR'))).toBe(true);
  });
});
