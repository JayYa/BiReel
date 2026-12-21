import fs from 'node:fs/promises';
import path from 'node:path';
import { clickWhenEnabled } from '../helpers/uiActions.js';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { App } from '../../src/client/App.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { chooseOption } from '../helpers/uiSelect.js';
import { createTestApp } from '../helpers/testEnv.js';
import { holdUntil, startGatedProxy } from '../helpers/gatedProxy.js';
import { createDeferred, extractOutputBase, trackLifecycleResources } from '../helpers/lifecycleJobs.js';

function makeVideoMetadata(videoId: string, title: string, includeSubtitles = true) {
  return JSON.stringify({
    id: videoId,
    title,
    channel: 'Test Channel',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: 240,
    language: 'en',
    formats: [
      { format_id: '136', height: 720, ext: 'mp4', vcodec: 'avc1', acodec: 'none' },
      { format_id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 5_000_000 },
      {
        format_id: '137',
        ext: 'mp4',
        vcodec: 'avc1.640028',
        acodec: 'none',
        height: 1080,
        fps: 30,
        filesize: 50_000_000,
      },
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

describe('Workbench download queue, live SSE progress, error state, and open folder UI', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('keeps the input ready and Jobs newest first through inspection and download failure', async () => {
    const user = userEvent.setup();
    const gate = createDeferred<void>();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        download: () => ({ exitCode: 1, stderr: 'ERROR: unavailable' }),
        async inspect({ url = '' }) {
          await gate.promise;
          const id = url.slice(-11);
          return { stdout: makeVideoMetadata(id, 'Title ' + id) };
        },
      }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    const input = await screen.findByLabelText('YouTube 视频链接');
    const submit = screen.getByRole('button', { name: '解析' });
    const linkBar = within(screen.getByRole('region', { name: '解析链接' }));
    const list = within(screen.getByRole('region', { name: '任务列表' }));
    try {
      await clickWhenEnabled(user, submit);
      expect(await linkBar.findByText('请输入 YouTube 视频链接')).toBeInTheDocument();
      await user.type(input, 'bad');
      await clickWhenEnabled(user, submit);
      expect(input).toHaveValue('bad');
      expect(await linkBar.findByText(/链接格式无效/)).toBeInTheDocument();
      await user.clear(input);
      for (const id of ['vidA1111111', 'vidB2222222', 'vidC3333333', 'vidD4444444']) {
        await user.click(input);
        await user.paste('https://youtu.be/' + id);
        await clickWhenEnabled(user, submit);
        expect(input).toHaveValue('');
        expect(submit).toBeEnabled();
        await list.findByText(id);
      }
      await list.findByText('等待解析');
      expect(list.getAllByText('解析中')).toHaveLength(3);
      expect(list.getAllByText(/^vid/).map((el) => el.textContent)).toEqual([
        'vidD4444444',
        'vidC3333333',
        'vidB2222222',
        'vidA1111111',
      ]);
      expect(list.getByText('4')).toBeInTheDocument();
    } finally {
      gate.resolve();
    }
    await waitFor(() => expect(list.getAllByRole('region', { name: '视频解析预览' })).toHaveLength(4));
    const cards = list.getAllByRole('region', { name: '视频解析预览' });
    if (!cards[0] || !cards[1]) throw new Error('expected two preview cards');
    const first = within(cards[0]);
    await chooseOption(user, first.getByRole('combobox', { name: '视频清晰度' }), /720p/);
    expect(within(cards[1]).getByRole('combobox', { name: '视频清晰度' })).toHaveTextContent('1080p');
    await chooseOption(user, first.getByRole('combobox', { name: '字幕轨道' }), /不下载字幕/);
    expect(within(cards[1]).getByRole('combobox', { name: '字幕轨道' })).not.toHaveTextContent('不下载字幕');
    await user.click(first.getByRole('button', { name: '开始下载' }));
    await list.findByText('下载失败');
    expect(list.getAllByText(/^Title vid/).map((el) => el.textContent)).toEqual([
      'Title vidD4444444',
      'Title vidC3333333',
      'Title vidB2222222',
      'Title vidA1111111',
    ]);
    expect(list.getByText('4')).toBeInTheDocument();
    await user.click(within(cards[1]).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(list.getByText('3')).toBeInTheDocument());
  });

  it('clears only completed history while retaining inspected and failed cards above it', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      jobs: ({ defaultDownloadDir }) =>
        ['doneA111111', 'doneB222222'].map((id) =>
          makeSeedJob({ id, videoId: id, title: id, defaultDownloadDir, status: 'completed' }),
        ),
      fakeYtDlp: createFakeYtDlp({
        inspect: ({ url }) =>
          url?.includes('vidA')
            ? { stdout: makeVideoMetadata('vidA1111111', 'Ready Video', false) }
            : { exitCode: 1, stderr: 'ERROR: unavailable' },
      }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    const input = await screen.findByLabelText('YouTube 视频链接');
    for (const id of ['vidA1111111', 'vidB2222222']) {
      await user.click(input);
      await user.paste('https://youtu.be/' + id);
      await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
    }
    const list = within(screen.getByRole('region', { name: '任务列表' }));
    await list.findByText('解析失败');
    await list.findByText('Ready Video');
    expect(list.getByText('4')).toBeInTheDocument();
    expect(
      list.getByText('Ready Video').compareDocumentPosition(list.getByText('doneA111111')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(list.getByRole('button', { name: /清除已完成/ }));
    await user.click(await screen.findByRole('button', { name: '清除 2 个' }));
    await list.findByText('2');
    expect(list.getByText('Ready Video')).toBeInTheDocument();
    expect(list.getByText('解析失败')).toBeInTheDocument();
  });

  it('starts a download from preview card, streams real-time SSE percent/speed, completes, and opens the VideoFolder', async () => {
    const user = userEvent.setup();
    const firstGate = createDeferred<void>();
    const firstStarted = createDeferred<void>();

    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: ({ url = '' }) => ({
          stdout: url.includes('vidA1111111')
            ? makeVideoMetadata('vidA1111111', 'Alpha Video: Live Progress', true)
            : makeVideoMetadata('vidB2222222', 'Beta Queued Video', false),
        }),
        async download(call, ctx) {
          const outputBase = extractOutputBase(call.argv);
          const urlArg = call.url ?? call.inspectionSnapshotPath ?? '';
          if (urlArg.includes('vidA1111111')) {
            firstStarted.resolve();
            await ctx.print('[download]  48.5% of 52.40MiB at    3.25MiB/s ETA 00:09');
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
      }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    try {
      await waitFor(() => {
        expect(screen.getByRole('button', { name: '翻译未配置' })).toBeInTheDocument();
      });
      const urlInput = screen.getByLabelText('YouTube 视频链接');
      await user.type(urlInput, 'https://www.youtube.com/watch?v=vidA1111111');
      await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

      await waitFor(() => {
        expect(screen.getByText('Alpha Video: Live Progress')).toBeInTheDocument();
      });

      const subtitleSelect = screen.getByRole('combobox', { name: '字幕轨道' });
      await chooseOption(user, subtitleSelect, /人工.*\(zh-Hans\)/);

      const startBtn = screen.getByRole('button', { name: '开始下载' });
      expect(startBtn).toBeEnabled();
      await user.click(startBtn);

      await firstStarted.promise;

      const jobList = screen.getByRole('region', { name: '任务列表' });
      await waitFor(() => {
        expect(within(jobList).getByText('Alpha Video: Live Progress')).toBeInTheDocument();
        expect(within(jobList).getByText('下载中')).toBeInTheDocument();
        expect(within(jobList).getByText(/48\.5%/)).toBeInTheDocument();
        expect(within(jobList).getByText(/3\.25MiB\/s/)).toBeInTheDocument();
      });

      await user.clear(urlInput);
      await user.type(urlInput, 'https://www.youtube.com/watch?v=vidB2222222');
      await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
      await waitFor(() => {
        expect(screen.getByText('Beta Queued Video')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: '开始下载' }));

      await waitFor(() => {
        expect(within(jobList).getByText('Beta Queued Video')).toBeInTheDocument();
        expect(within(jobList).getByText('排队下载中')).toBeInTheDocument();
      });

      expect(within(jobList).getAllByRole('article')[0]).toHaveAccessibleName('任务 Beta Queued Video');

      firstGate.resolve();

      await waitFor(() => {
        expect(within(jobList).getAllByText('已完成')).toHaveLength(2);
      });

      const openButtons = within(jobList).getAllByRole('button', { name: '打开所在文件夹' });
      const [, alphaOpenButton] = openButtons;
      if (!alphaOpenButton) throw new Error('expected two open-folder buttons');
      await user.click(alphaOpenButton);

      const expectedAlphaFolder = path.join(backend.defaultDownloadDir, 'Alpha Video Live Progress [vidA1111111]');
      await waitFor(() => {
        expect(backend.desktopShellCalls.openedFolders).toContain(expectedAlphaFolder);
      });
    } finally {
      firstGate.resolve();
    }
  });

  it('displays download_failed error details and shows guidance when defaultDownloadDir is invalid', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({ stdout: makeVideoMetadata('failUI00001', 'Broken Stream Video', false) }),
        download: () => ({ exitCode: 1, stderr: 'ERROR: Requested format is not available' }),
      }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '翻译未配置' })).toBeInTheDocument();
    });

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://www.youtube.com/watch?v=failUI00001');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('Broken Stream Video')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(within(jobList).getByText('下载失败')).toBeInTheDocument();
      expect(within(jobList).getByText(/Requested format is not available/)).toBeInTheDocument();
    });

    const badFile = path.join(backend.dataDir, 'file-not-dir.txt');
    await fs.writeFile(badFile, 'x', 'utf8');
    await fetch(`${backend.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDownloadDir: badFile }),
    });

    await user.type(urlInput, 'https://www.youtube.com/watch?v=failUI00001');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
    await user.click(screen.getByRole('button', { name: '再次下载' }));
    const preview = await within(jobList).findByRole('region', { name: '视频解析预览' });
    expect(
      preview.compareDocumentPosition(within(jobList).getByText('下载失败')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: '开始下载' }));

    await waitFor(() => {
      expect(screen.getByText(/默认下载路径指向的不是文件夹/)).toBeInTheDocument();
    });
  });

  it('keeps 开始下载 pending until the server accepts the start command', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({ stdout: makeVideoMetadata('pendDl00001', 'Pending Start Video', false) }),
        download: () => ({ exitCode: 1, stderr: 'ERROR: stop here' }),
      }),
    });
    harnesses.push(backend);
    const gate = createDeferred();
    const createRequests: string[] = [];
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res, forward) => {
      if (req.method !== 'POST' || !req.url?.endsWith('/start-download')) return false;
      createRequests.push(req.url);
      holdUntil(gate.promise, res, forward);
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://www.youtube.com/watch?v=pendDl00001');
    await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
    expect(await screen.findByText('Pending Start Video')).toBeInTheDocument();

    const startBtn = screen.getByRole('button', { name: '开始下载' });
    expect(startBtn).toBeEnabled();
    await user.click(startBtn);
    await waitFor(() => expect(createRequests).toHaveLength(1));
    expect(startBtn).toHaveAttribute('aria-busy', 'true');
    await user.click(startBtn);

    gate.resolve();
    const jobList = screen.getByRole('region', { name: '任务列表' });
    expect(await within(jobList).findByText('Pending Start Video')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: '视频解析预览' })).not.toBeInTheDocument());
    expect(createRequests).toHaveLength(1);
    expect(within(jobList).getAllByText('Pending Start Video')).toHaveLength(1);
  });
});
