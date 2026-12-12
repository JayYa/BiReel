import fs from 'node:fs/promises';
import http from 'node:http';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { chooseOption } from '../helpers/uiSelect.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import {
  answerPreAnalysis,
  createDeferred,
  extractOutputBase,
  extractTargetCues,
  isPreAnalysisRequest,
} from '../helpers/lifecycleJobs.js';
import { required } from '../helpers/narrow.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';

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
      {
        format_id: '137',
        ext: 'mp4',
        vcodec: 'avc1.640028',
        acodec: 'none',
        height: 1080,
        fps: 30,
        filesize: 40_000_000,
      },
    ],
    subtitles: {
      en: [{ ext: 'vtt', name: 'English' }],
      'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    },
    automatic_captions: {},
  });
}

describe('Workbench API Key pre-submission guard & live translation progress UI', () => {
  const harnesses: TestAppHarness[] = [];
  const rawServers: http.Server[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (rawServers.length > 0) {
      const srv = rawServers.pop();
      if (!srv) break;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('blocks submitting a non-Chinese subtitle job when DeepSeek API Key is missing, navigates to Settings, and allows Chinese/no-subtitle without a key', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({ stdout: makeVideoMetadata('guardUI0001', 'API Key Guard Demo') }),
        async download(call) {
          const outputBase = extractOutputBase(call.argv);
          await fs.writeFile(`${outputBase}.mp4`, 'video', 'utf8');
          await fs.writeFile(
            `${outputBase}.zh-Hans.vtt`,
            'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n中文字幕\n',
            'utf8',
          );
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '翻译未配置' })).toBeInTheDocument();
    });

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://www.youtube.com/watch?v=guardUI0001');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('API Key Guard Demo')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((el) => /DeepSeek API Key/.test(el.textContent ?? ''))).toBe(true);
    expect(backend.fakeYtDlp?.calls.filter((c) => c.action === 'download')).toHaveLength(0);

    const previewCard = screen.getByRole('region', { name: '视频解析预览' });
    const goSettingsBtns = within(previewCard).getAllByRole('button', { name: /前往设置/ });
    await user.click(required(goSettingsBtns[0], 'go-to-settings button'));
    expect(await screen.findByLabelText(/DeepSeek API Key/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '工作台' }));
    const urlInput2 = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput2, 'https://www.youtube.com/watch?v=guardUI0001');
    await user.click(screen.getByRole('button', { name: '解析' }));
    await waitFor(() => {
      expect(screen.getByText('API Key Guard Demo')).toBeInTheDocument();
    });

    await chooseOption(user, screen.getByRole('combobox', { name: '字幕轨道' }), /人工.*\(zh-Hans\)/);
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(within(jobList).getByText('已完成')).toBeInTheDocument();
    });
  });

  it('shows 正在分析全文… during Pre-analysis, then the live translation progress bar and cue counts until completion', async () => {
    const user = userEvent.setup();
    const preAnalysisReached = createDeferred<void>();
    const preAnalysisGate = createDeferred<void>();
    const batch2Gate = createDeferred<void>();
    const batch1Done = createDeferred<void>();
    let batchRequests = 0;

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on(
        'end',
        () =>
          void (async () => {
            const bodyText = Buffer.concat(chunks).toString('utf8');
            if (isPreAnalysisRequest(JSON.parse(bodyText))) {
              preAnalysisReached.resolve();
              await preAnalysisGate.promise;
              answerPreAnalysis(bodyText, res);
              return;
            }
            batchRequests += 1;
            const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
          })(),
      );
    });
    rawServers.push(server);
    await listenOnFetchSafePort(server);
    const stubUrl = `http://127.0.0.1:${boundPort(server)}`;

    const formatSrtTime = (totalSeconds: number, ms: string) => {
      const mm = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
      const ss = String(totalSeconds % 60).padStart(2, '0');
      return `00:${mm}:${ss},${ms}`;
    };
    const fortySrt = Array.from({ length: 40 }, (_, i) => {
      const start = formatSrtTime(i * 2, '000');
      const end = formatSrtTime(i * 2 + 1, '500');
      return `${i + 1}\n${start} --> ${end}\nEnglish line ${i + 1}.`;
    }).join('\n\n');

    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({ stdout: makeVideoMetadata('progUI00001', 'Live Translation Progress Demo') }),
        async download(call) {
          const outputBase = extractOutputBase(call.argv);
          await fs.writeFile(`${outputBase}.mp4`, 'video', 'utf8');
          await fs.writeFile(`${outputBase}.en.srt`, fortySrt, 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      }),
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
      await waitFor(() => {
        expect(screen.getByText('环境就绪')).toBeInTheDocument();
      });

      await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://www.youtube.com/watch?v=progUI00001');
      await user.click(screen.getByRole('button', { name: '解析' }));

      await waitFor(() => {
        expect(screen.getByText('Live Translation Progress Demo')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: '开始下载' }));

      await preAnalysisReached.promise;
      const jobList = screen.getByRole('region', { name: '任务列表' });
      await waitFor(() => {
        expect(within(jobList).getByText('正在分析全文…')).toBeInTheDocument();
      });
      expect(within(jobList).queryByText(/\d+\s*\/\s*40\s*条/)).not.toBeInTheDocument();
      preAnalysisGate.resolve();

      await batch1Done.promise;

      await waitFor(() => {
        expect(within(jobList).getByText('翻译中')).toBeInTheDocument();
        expect(within(jobList).getByText(/30\s*\/\s*40\s*条/)).toBeInTheDocument();
        expect(within(jobList).getByRole('progressbar', { name: '翻译进度' })).toBeInTheDocument();
      });
      const translationBar = within(jobList).getByRole('progressbar', { name: '翻译进度' });
      expect(translationBar).toHaveAttribute('aria-valuenow', '30');
      expect(translationBar).toHaveAttribute('aria-valuemin', '0');
      expect(translationBar).toHaveAttribute('aria-valuemax', '40');
      expect(translationBar).toHaveAttribute('aria-valuetext', '75%');

      batch2Gate.resolve();

      await waitFor(() => {
        expect(within(jobList).getByText('已完成')).toBeInTheDocument();
        expect(within(jobList).getByText(/40\s*\/\s*40\s*条/)).toBeInTheDocument();
      });

      expect(batchRequests).toBe(2);
    } finally {
      preAnalysisGate.resolve();
      batch2Gate.resolve();
    }
  });
});
