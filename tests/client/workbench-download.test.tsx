// @vitest-environment jsdom
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import type { YtDlpDownloadOptions } from '../../src/server/hostAdapter.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function makeVideoMetadata(videoId: string, title: string, includeSubtitles = true) {
  return JSON.stringify({
    id: videoId,
    title,
    channel: 'Test Channel',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: 240,
    language: 'en',
    formats: [
      { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 5_000_000 },
      { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, fps: 30, filesize: 50_000_000 },
    ],
    subtitles: includeSubtitles
      ? {
          'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
          en: [{ ext: 'vtt', name: 'English' }],
        }
      : {},
    automatic_captions: {},
  });
}

function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  return args[idx + 1]!.replace(/\.%\(ext\)s$/, '');
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('Workbench download queue, live SSE progress, error state, and open folder UI', () => {
  const harnesses: TestAppHarness[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()!.cleanup();
    }
  });

  it('starts a download from preview card, streams real-time SSE percent/speed, completes, and opens the VideoFolder', async () => {
    const user = userEvent.setup();
    const firstGate = createDeferred<void>();
    const firstStarted = createDeferred<void>();

    const backend = await createTestApp({
      hostOverrides: {
        async inspectVideo(options) {
          if (options.url.includes('vidA1111111')) {
            return makeVideoMetadata('vidA1111111', 'Alpha Video: Live Progress', true);
          }
          return makeVideoMetadata('vidB2222222', 'Beta Queued Video', false);
        },
        async downloadWithYtDlp(options: YtDlpDownloadOptions) {
          const outputBase = extractOutputBase(options.args);
          const urlArg = options.args[options.args.length - 1] ?? '';
          if (urlArg.includes('vidA1111111')) {
            firstStarted.resolve();
            options.onProgress?.({
              percent: 48.5,
              speedText: '3.25MiB/s',
              totalSizeText: '52.40MiB',
            });
            await firstGate.promise;
            await fs.writeFile(`${outputBase}.mp4`, 'alpha-video', 'utf8');
            await fs.writeFile(
              `${outputBase}.zh-Hans.vtt`,
              'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n中文字幕测试\n',
              'utf8',
            );
            return { exitCode: 0, stdout: 'ok', stderr: '' };
          }
          await fs.writeFile(`${outputBase}.mp4`, 'beta-video', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    try {
      // 1. Inspect and start first video with Chinese subtitle
      const urlInput = screen.getByLabelText('YouTube 视频链接');
      await user.type(urlInput, 'https://www.youtube.com/watch?v=vidA1111111');
      await user.click(screen.getByRole('button', { name: '解析' }));

      await waitFor(
        () => {
          expect(screen.getByText('Alpha Video: Live Progress')).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      const subtitleSelect = screen.getByLabelText('字幕轨道');
      await user.selectOptions(subtitleSelect, 'manual:zh-Hans');

      const startBtn = screen.getByRole('button', { name: '开始下载' });
      expect(startBtn).toBeEnabled();
      await user.click(startBtn);

      await firstStarted.promise;

      // Live SSE should show downloading status, percent, and speed
      const jobList = screen.getByRole('region', { name: '任务列表' });
      await waitFor(
        () => {
          expect(within(jobList).getByText('Alpha Video: Live Progress')).toBeInTheDocument();
          expect(within(jobList).getByText('下载中')).toBeInTheDocument();
          expect(within(jobList).getByText(/48\.5%/)).toBeInTheDocument();
          expect(within(jobList).getByText(/3\.25MiB\/s/)).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      // 2. Inspect and submit second video while first is still downloading -> shows 排队下载中
      await user.clear(urlInput);
      await user.type(urlInput, 'https://www.youtube.com/watch?v=vidB2222222');
      await user.click(screen.getByRole('button', { name: '解析' }));
      await waitFor(
        () => {
          expect(screen.getByText('Beta Queued Video')).toBeInTheDocument();
        },
        { timeout: 5000 },
      );
      await user.click(screen.getByRole('button', { name: '开始下载' }));

      await waitFor(
        () => {
          expect(within(jobList).getByText('Beta Queued Video')).toBeInTheDocument();
          expect(within(jobList).getByText('排队下载中')).toBeInTheDocument();
        },
        { timeout: 5000 },
      );

      // 3. Finish first video -> both complete via SSE
      firstGate.resolve();

      await waitFor(
        () => {
          expect(within(jobList).getAllByText('已完成')).toHaveLength(2);
        },
        { timeout: 5000 },
      );

      // 4. Click 打开所在文件夹 on Alpha Video -> invokes hostAdapter.openFolder
      const openButtons = within(jobList).getAllByRole('button', { name: '打开所在文件夹' });
      expect(openButtons).toHaveLength(2);
      // Newest job (Beta) is first, Alpha is second
      await user.click(openButtons[1]!);

      const expectedAlphaFolder = path.join(
        backend.defaultDownloadDir,
        'Alpha Video Live Progress [vidA1111111]',
      );
      await waitFor(
        () => {
          expect(backend.hostCalls.openedFolders).toContain(expectedAlphaFolder);
        },
        { timeout: 5000 },
      );
    } finally {
      firstGate.resolve();
    }
  });

  it('displays download_failed error details and shows guidance when defaultDownloadDir is invalid', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      hostOverrides: {
        async inspectVideo() {
          return makeVideoMetadata('failUI00001', 'Broken Stream Video', false);
        },
        async downloadWithYtDlp() {
          return {
            exitCode: 1,
            stdout: '',
            stderr: 'ERROR: Requested format is not available',
          };
        },
      },
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://www.youtube.com/watch?v=failUI00001');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(
      () => {
        expect(screen.getByText('Broken Stream Video')).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(
      () => {
        expect(within(jobList).getByText('下载失败')).toBeInTheDocument();
        expect(within(jobList).getByText(/Requested format is not available/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Now break defaultDownloadDir (point to a regular file) and attempt to submit again
    const badFile = path.join(backend.dataDir, 'file-not-dir.txt');
    await fs.writeFile(badFile, 'x', 'utf8');
    await fetch(`${backend.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDownloadDir: badFile }),
    });

    await user.click(screen.getByRole('button', { name: '开始下载' }));

    await waitFor(
      () => {
        expect(screen.getByText(/默认下载路径指向的不是文件夹/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
  });
});
