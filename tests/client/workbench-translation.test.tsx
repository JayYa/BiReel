// @vitest-environment jsdom
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function makeVideoMetadata(videoId: string, title: string) {
  return JSON.stringify({
    id: videoId,
    title,
    channel: 'BiReel Studio',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: 180,
    language: 'en',
    formats: [
      { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 4_000_000 },
      { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, filesize: 40_000_000 },
    ],
    subtitles: {
      en: [{ ext: 'vtt', name: 'English' }],
      'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    },
    automatic_captions: {},
  });
}

function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  return args[idx + 1]!.replace(/\.%\(ext\)s$/, '');
}

function extractTargetCues(bodyJson: unknown): Array<{ index: number; text: string }> {
  const payload = bodyJson as { messages?: Array<{ role: string; content: string }> };
  const userMsg = payload.messages?.find((m) => m.role === 'user')?.content ?? '';
  const marker = 'TARGET_CUES_JSON:';
  const idx = userMsg.indexOf(marker);
  if (idx === -1) return [];
  return JSON.parse(userMsg.slice(idx + marker.length).trim()) as Array<{ index: number; text: string }>;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Workbench API Key pre-submission guard & live translation progress UI', () => {
  const harnesses: TestAppHarness[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop()!;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('blocks submitting a non-Chinese subtitle job when DeepSeek API Key is missing, navigates to Settings, and allows Chinese/no-subtitle without a key', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return makeVideoMetadata('guardUI0001', 'API Key Guard Demo');
        },
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'video', 'utf8');
          await fs.writeFile(
            `${outputBase}.zh-Hans.vtt`,
            'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n中文字幕\n',
            'utf8',
          );
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    // Wait for initial settings + health load to actually complete
    await waitFor(
      () => {
        expect(screen.getByText('环境就绪')).toBeInTheDocument();
        expect(screen.getByText(/未配置 API Key/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://www.youtube.com/watch?v=guardUI0001');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(
      () => {
        expect(screen.getByText('API Key Guard Demo')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Default track is manual:en (non-Chinese) -> clicking 开始下载 MUST be blocked client-side before calling backend
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((el) => /DeepSeek API Key/.test(el.textContent ?? ''))).toBe(true);
    expect(backend.hostCalls.downloadWithYtDlpCalls).toHaveLength(0);

    // Clicking 前往设置 navigates directly to Settings page
    const previewCard = screen.getByRole('region', { name: '视频解析预览' });
    const goSettingsBtns = within(previewCard).getAllByRole('button', { name: /前往设置/ });
    await user.click(goSettingsBtns[0]!);
    expect(await screen.findByLabelText(/DeepSeek API Key/)).toBeInTheDocument();

    // Go back to Workbench, switch to Chinese subtitle -> allowed without API key!
    await user.click(screen.getByRole('button', { name: '工作台' }));
    const urlInput2 = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput2, 'https://www.youtube.com/watch?v=guardUI0001');
    await user.click(screen.getByRole('button', { name: '解析' }));
    await waitFor(
      () => {
        expect(screen.getByText('API Key Guard Demo')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    await user.selectOptions(screen.getByLabelText('字幕轨道'), 'manual:zh-Hans');
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(
      () => {
        expect(within(jobList).getByText('已完成')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
  });

  it('displays live SSE translation progress bar and cue counts (completedCues / totalCues) on Workbench job card until completion', async () => {
    const user = userEvent.setup();
    const batch2Gate = createDeferred<void>();
    const batch1Done = createDeferred<void>();
    let batchRequests = 0;

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', async () => {
        batchRequests += 1;
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        const cues = extractTargetCues(body);

        if (cues.some((c) => c.index === 1)) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      translations: cues.map((c) => ({ index: c.index, text: `译文 ${c.index}` })),
                    }),
                  },
                },
              ],
            }),
          );
          batch1Done.resolve();
          return;
        }

        await batch2Gate.promise;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    translations: cues.map((c) => ({ index: c.index, text: `译文 ${c.index}` })),
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    rawServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const stubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // Build 25 cues so default batchSize=20 splits into 2 batches (20 + 5)
    const twentyFiveSrt = Array.from({ length: 25 }, (_, i) => {
      const s = String(i * 2).padStart(2, '0');
      const e = String(i * 2 + 1).padStart(2, '0');
      return `${i + 1}\n00:00:${s},000 --> 00:00:${e},500\nEnglish line ${i + 1}.`;
    }).join('\n\n');

    const backend = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return makeVideoMetadata('progUI00001', 'Live Translation Progress Demo');
        },
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          await fs.writeFile(`${outputBase}.mp4`, 'video', 'utf8');
          await fs.writeFile(`${outputBase}.en.srt`, twentyFiveSrt, 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(backend);

    await fetch(`${backend.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-ui-live-progress', baseUrl: stubUrl },
      }),
    });

    render(<App apiBaseUrl={backend.baseUrl} />);

    try {
      await waitFor(
        () => {
          expect(screen.getByText(/已配置/)).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      await user.type(
        screen.getByLabelText('YouTube 视频链接'),
        'https://www.youtube.com/watch?v=progUI00001',
      );
      await user.click(screen.getByRole('button', { name: '解析' }));

      await waitFor(
        () => {
          expect(screen.getByText('Live Translation Progress Demo')).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      await user.click(screen.getByRole('button', { name: '开始下载' }));

      await batch1Done.promise;

      const jobList = screen.getByRole('region', { name: '任务列表' });
      await waitFor(
        () => {
          expect(within(jobList).getByText('翻译中')).toBeInTheDocument();
          expect(within(jobList).getByText(/20\s*\/\s*25\s*条/)).toBeInTheDocument();
          expect(within(jobList).getByRole('progressbar', { name: '翻译进度' })).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      batch2Gate.resolve();

      await waitFor(
        () => {
          expect(within(jobList).getByText('已完成')).toBeInTheDocument();
          expect(within(jobList).getByText(/25\s*\/\s*25\s*条/)).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      expect(batchRequests).toBe(2);
    } finally {
      batch2Gate.resolve();
    }
  });
});
