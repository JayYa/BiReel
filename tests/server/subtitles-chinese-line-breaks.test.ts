import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, dialogues, srt } from '../helpers/bilingualInput.js';
import { createFakeDeepSeek, translationsReply } from '../helpers/fakeDeepSeek.js';
import { required } from '../helpers/narrow.js';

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
    const text = required(dialogue, 'dialogue').split('ZhMain,,0,0,0,,')[1];
    const chinese = required(required(text, 'dialogue text').split('\\N{\\rSourceSub')[0], 'Chinese line');
    return chinese.split('\\N');
  }

  it('keeps a translation that fits the canvas on one line and strips trailing pause punctuation', async () => {
    expect(await chineseLines('\u5b57'.repeat(30), 'landscape')).toEqual(['\u5b57'.repeat(30)]);
    expect(await chineseLines('\u5b57'.repeat(18), 'portrait')).toEqual(['\u5b57'.repeat(18)]);
    expect(await chineseLines('这其实相当重要。', 'portrait')).toEqual(['这其实相当重要']);
    expect(await chineseLines('这太疯狂了！', 'portrait')).toEqual(['这太疯狂了！']);
    expect(await chineseLines('有什么陷阱？', 'portrait')).toEqual(['有什么陷阱？']);
  });

  it('adds spaces between Chinese and Latin/digits and breaks at punctuation without leaving trailing commas', async () => {
    expect(await chineseLines('任天堂悄悄发布了一则关于《时之笛》重制版的重大消息，', 'landscape')).toEqual([
      '任天堂悄悄发布了一则关于《时之笛》重制版的重大消息',
    ]);
    expect(await chineseLines('任天堂今天悄悄发布了一则关于《时之笛》重制版的重大消息，', 'portrait')).toEqual([
      '任天堂今天悄悄发布了一则关于',
      '《时之笛》重制版的重大消息',
    ]);
    expect(await chineseLines('它被设计为Switch 2独占，这意味着它将以完整的', 'portrait')).toEqual([
      '它被设计为 Switch 2 独占',
      '这意味着它将以完整的',
    ]);
    expect(await chineseLines('这在我的MacBook上稳定跑60帧，', 'landscape')).toEqual([
      '这在我的 MacBook 上稳定跑 60 帧',
    ]);
    expect(await chineseLines('使用中，90%以上都会是这个模型。', 'landscape')).toEqual([
      '使用中，90% 以上都会是这个模型',
    ]);
  });

  it('fits a portrait line into the narrow canvas without splitting words or stranding punctuation', async () => {
    const translation = '任天堂悄悄发布了一则关于《时之笛》重制版的重大消息，Switch 2底座模式支持HDR输出。';
    const lines = await chineseLines(translation, 'portrait');

    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join('').replaceAll(/[ ，。]/g, '')).toBe(translation.replaceAll(/[ ，。]/g, ''));
    for (const line of lines) {
      expect(Array.from(line).filter((char) => /\p{Script=Han}/u.test(char)).length).toBeLessThanOrEqual(18);
      expect(line).not.toMatch(/^[，。》]|《$/);
      expect(line).not.toMatch(/[，。、；：]$/);
    }
    expect(lines.some((line) => line.includes('Switch'))).toBe(true);
    expect(lines.some((line) => line.includes('HDR'))).toBe(true);
  });

  it('prefers sentence and clause punctuation over splitting a Chinese word near the midpoint', async () => {
    expect(await chineseLines('OpenAI这次是真的回归了。这不是又一次失误。我一直在更用力地', 'portrait')).toEqual([
      'OpenAI 这次是真的回归了',
      '这不是又一次失误。我一直在更用力地',
    ]);

    expect(await chineseLines('那都结束了。我不得不设置更多电脑，就为了不断看看', 'portrait')).toEqual([
      '那都结束了。我不得不设置更多电脑',
      '就为了不断看看',
    ]);

    expect(await chineseLines('希望在 T3 Code 的工作里用 Work OS，但它不适合', 'portrait')).toEqual([
      '希望在 T3 Code 的工作里用 Work OS',
      '但它不适合',
    ]);

    const lines = await chineseLines('使用中，90%以上都会是这个模型来处理我的帖子。它就是我会', 'portrait');
    expect(lines).toHaveLength(2);
    expect(lines.some((line) => line.includes('模型'))).toBe(true);
    expect(lines[0]).not.toMatch(/模$/);
    expect(lines[0]).not.toMatch(/[，。]$/);
  });

  it('keeps Chinese words, version numbers, and URLs intact when wrapping without nearby punctuation', async () => {
    const lines = await chineseLines('我迫不及待想把这款6.3模型生成的所有酷炫功能分享给你们看看', 'portrait');
    expect(lines).toHaveLength(2);
    expect(lines.some((line) => line.includes('6.3'))).toBe(true);
    expect(lines.some((line) => line.includes('模型'))).toBe(true);
    expect(lines.some((line) => line.includes('功能'))).toBe(true);
    expect(lines[1]).not.toMatch(/^[的地得了着过]/);

    const urlLines = await chineseLines('请访问https://example.com查看今晚10:30公布的1,000份评测结果。', 'portrait');
    expect(urlLines.some((line) => line.includes('https://example.com'))).toBe(true);
    expect(urlLines.some((line) => line.includes('10:30'))).toBe(true);
    expect(urlLines.some((line) => line.includes('1,000'))).toBe(true);

    const titleLines = await chineseLines('任天堂今天发布了一则关于《黑神话2》重制版的重磅消息。', 'portrait');
    expect(titleLines.some((line) => line.includes('《黑神话 2》'))).toBe(true);

    expect(await chineseLines('他说：“这模型真的太不可思议了。”然后立刻展示了一个演示。', 'portrait')).toEqual([
      '他说：“这模型真的太不可思议了。”',
      '然后立刻展示了一个演示',
    ]);
  });
});
