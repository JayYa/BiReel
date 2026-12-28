import { describe, expect, it } from 'vitest';
import { buildBilingualSubtitle } from '../../src/server/subtitles/index.js';
import { bilingualInput as input, dialogues, manualCues, srt } from '../helpers/bilingualInput.js';
import { createFakeClock } from '../helpers/fakeClock.js';
import { createFakeDeepSeek, deepSeekFailure, translationsReply } from '../helpers/fakeDeepSeek.js';
import { createDeferred, waitForCondition } from '../helpers/lifecycleJobs.js';
import { rejection, required } from '../helpers/narrow.js';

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
    expect(dialogues(result.assContent)[64]).toContain('中文 65\\N{\\rSourceSub}Sentence number 65.');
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

  it('retries when DeepSeek returns punctuation-only text for a substantive cue', async () => {
    const clock = createFakeClock();
    let attempts = 0;
    const deepSeek = createFakeDeepSeek((call) => {
      attempts += 1;
      if (attempts === 1) {
        return translationsReply(call.targetCues, (cue) =>
          cue.index === 2 ? '。' : '在 iMessage 里，Grok Bot 会连接到你为它接入的所有服务',
        );
      }
      return translationsReply(call.targetCues, (cue) =>
        cue.index === 2 ? '由你为 Grok Bot 接入的那些服务' : '在 iMessage 里，Grok Bot 会连接到所有服务',
      );
    });

    const translation = buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(
          ['00:00:47,439', '00:00:50,400', "in iMessage, Grok Bot's going to\nbe connected to all of the services"],
          ['00:00:50,840', '00:00:51,940', 'that you connect Grok Bot to.'],
        ),
        deepSeek,
        clock,
      }),
    );

    await clock.waitForTimer(600);
    expect(attempts).toBe(1);
    await clock.advance(600);

    const result = await translation;
    expect(attempts).toBe(2);
    const retryMessages = required(deepSeek.calls[1], 'retry call').messages;
    expect(retryMessages.at(-2)?.role).toBe('assistant');
    expect(retryMessages.at(-1)?.content).toContain('#2');
    expect(dialogues(result.assContent)).toEqual([
      "Dialogue: 1,0:00:47.44,0:00:50.40,ZhMain,,0,0,0,,在 iMessage 里，Grok Bot 会连接到所有服务\\N{\\rSourceSub}in iMessage, Grok Bot's going to\\Nbe connected to all of the services",
      'Dialogue: 1,0:00:50.84,0:00:51.94,ZhMain,,0,0,0,,由你为 Grok Bot 接入的那些服务\\N{\\rSourceSub}that you connect Grok Bot to.',
    ]);
  });

  it('retries when a multi-line translation contains a punctuation-only line', async () => {
    const clock = createFakeClock();
    let attempts = 0;
    const deepSeek = createFakeDeepSeek((call) => {
      attempts += 1;
      return translationsReply(call.targetCues, () => (attempts === 1 ? '前面内容\n。' : '前面内容'));
    });

    const translation = buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', 'Some content.']),
        deepSeek,
        clock,
      }),
    );

    await clock.waitForTimer(600);
    await clock.advance(600);

    const result = await translation;
    expect(attempts).toBe(2);
    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 1,0:00:01.00,0:00:02.00,ZhMain,,0,0,0,,前面内容\\N{\\rSourceSub}Some content.',
    ]);
  });

  it('allows punctuation-only translation when the source cue is itself punctuation, and preserves music symbols', async () => {
    const deepSeek = createFakeDeepSeek((call) =>
      translationsReply(call.targetCues, (cue) => (cue.index === 1 ? '……' : '♪')),
    );

    const result = await buildBilingualSubtitle(
      input({
        sourceSubtitle: srt(['00:00:01,000', '00:00:02,000', '...'], ['00:00:02,500', '00:00:03,500', '♪']),
        deepSeek,
      }),
    );

    expect(deepSeek.calls).toHaveLength(1);
    expect(dialogues(result.assContent)).toEqual([
      'Dialogue: 1,0:00:01.00,0:00:02.00,ZhMain,,0,0,0,,……\\N{\\rSourceSub}...',
      'Dialogue: 1,0:00:02.50,0:00:03.50,ZhMain,,0,0,0,,♪\\N{\\rSourceSub}♪',
    ]);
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
