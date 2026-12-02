import fs from 'node:fs/promises';
import http from 'node:http';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import type { JobsListResponse } from '../../src/shared/types.js';
import { readJson } from '../helpers/companionExtension.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';
import { boundPort, listenOnFetchSafePort } from '../helpers/ports.js';

function makeVideoMetadata(videoId: string, title: string, includeSubtitles = true) {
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
    subtitles: includeSubtitles
      ? {
          en: [{ ext: 'vtt', name: 'English' }],
        }
      : {},
    automatic_captions: {},
  });
}

function extractOutputBase(args: string[]): string {
  const idx = args.indexOf('-o');
  return (args[idx + 1] ?? '').replace(/\.%\(ext\)s$/, '');
}

function extractTargetCues(bodyJson: unknown): Array<{ index: number; text: string }> {
  const payload = bodyJson as { messages?: Array<{ role: string; content: string }> };
  const userMsg = payload.messages?.find((m) => m.role === 'user')?.content ?? '';
  const marker = 'TARGET_CUES_JSON:';
  const idx = userMsg.indexOf(marker);
  if (idx === -1) return [];
  return JSON.parse(userMsg.slice(idx + marker.length).trim()) as Array<{
    index: number;
    text: string;
  }>;
}

describe('Workbench lifecycle controls UI: cancel, retry-download, retry-translation, delete modal', () => {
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

  it('cancels an active download from the job card, cleans .part files, then retries download to completion via SSE', async () => {
    const user = userEvent.setup();
    let downloadAttempt = 0;

    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => ({ stdout: makeVideoMetadata('uiCancel001', 'UI Cancel & Retry Video', false) }),
        async download(call, ctx) {
          downloadAttempt += 1;
          const outputBase = extractOutputBase(call.argv);

          if (downloadAttempt === 1) {
            await fs.writeFile(`${outputBase}.f137.mp4.part`, 'partial', 'utf8');
            await ctx.print('[download]  35.0% of ~50.00MiB at    3.2MiB/s ETA 00:10');
            await new Promise<void>((resolve) => {
              if (ctx.signal?.aborted) {
                resolve();
                return;
              }
              ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return { exitCode: 1, stdout: '', stderr: 'aborted' };
          }

          await fs.writeFile(`${outputBase}.mp4`, 'complete-video', 'utf8');
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      }),
    });
    harnesses.push(backend);

    render(<App apiBaseUrl={backend.baseUrl} />);

    await user.type(
      screen.getByLabelText('YouTube 视频链接'),
      'https://www.youtube.com/watch?v=uiCancel001',
    );
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('UI Cancel & Retry Video')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(within(jobList).getByText('下载中')).toBeInTheDocument();
      expect(within(jobList).getByText(/35\.0%|35%/)).toBeInTheDocument();
    });

    const cancelBtn = within(jobList).getByRole('button', { name: '取消' });
    expect(within(jobList).queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(within(jobList).queryByRole('button', { name: '重试下载' })).not.toBeInTheDocument();

    await user.click(cancelBtn);

    await waitFor(() => {
      expect(within(jobList).getByText('已取消')).toBeInTheDocument();
      expect(within(jobList).getByRole('button', { name: '重试下载' })).toBeEnabled();
    });

    const jobsResp = await readJson<JobsListResponse>(await fetch(`${backend.baseUrl}/api/jobs`));
    const [cancelledJob] = jobsResp.jobs;
    if (!cancelledJob) throw new Error('expected the cancelled job');
    const folder = cancelledJob.output.videoFolder;
    const entries = await fs.readdir(folder);
    expect(entries.some((f) => f.includes('.part'))).toBe(false);

    const retryBtn = within(jobList).getByRole('button', { name: '重试下载' });
    await user.click(retryBtn);

    await waitFor(() => {
      expect(within(jobList).getByText('已完成')).toBeInTheDocument();
    });
    expect(downloadAttempt).toBe(2);
    expect(within(jobList).getByRole('button', { name: '打开所在文件夹' })).toBeInTheDocument();
    expect(within(jobList).getByRole('button', { name: '删除' })).toBeInTheDocument();
  });

  it('retries translation only after translation_failed without re-downloading, and supports delete confirmation modal (keep folder vs delete folder)', async () => {
    const user = userEvent.setup();
    let failTranslation = true;

    const stubServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (failTranslation) {
          res.statusCode = 402;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
          return;
        }
        const cues = extractTargetCues(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    translations: cues.map((c) => ({ index: c.index, text: `界面重试译文 ${c.index}` })),
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    rawServers.push(stubServer);
    await listenOnFetchSafePort(stubServer);
    const stubUrl = `http://127.0.0.1:${boundPort(stubServer)}`;

    let inspectCounter = 0;
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: () => {
          inspectCounter += 1;
          return {
            stdout:
              inspectCounter === 1
                ? makeVideoMetadata('uiTrans0001', 'UI Retry Translation Video', true)
                : makeVideoMetadata('uiPurge0002', 'UI Delete Files Video', false),
          };
        },
        async download(call) {
          const outputBase = extractOutputBase(call.argv);
          const url = call.url ?? call.inspectionSnapshotPath ?? '';
          await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
          if (url.includes('uiTrans0001')) {
            await fs.writeFile(
              `${outputBase}.en.srt`,
              '1\n00:00:01,000 --> 00:00:03,000\nTranslate me once.\n',
              'utf8',
            );
          }
          return { exitCode: 0, stdout: 'ok', stderr: '' };
        },
      }),
    });
    harnesses.push(backend);

    await fetch(`${backend.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-ui-lifecycle', baseUrl: stubUrl } }),
    });

    render(<App apiBaseUrl={backend.baseUrl} />);

    await waitFor(() => {
      expect(screen.getByText(/已配置/)).toBeInTheDocument();
    });

    const urlInput = screen.getByLabelText('YouTube 视频链接');
    await user.type(urlInput, 'https://www.youtube.com/watch?v=uiTrans0001');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('UI Retry Translation Video')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(within(jobList).getByText('翻译失败')).toBeInTheDocument();
    });
    expect(backend.fakeYtDlp?.calls.filter((c) => c.action === 'download')).toHaveLength(1);

    failTranslation = false;
    await user.click(within(jobList).getByRole('button', { name: '仅重试翻译' }));

    await waitFor(() => {
      expect(within(jobList).getByText('已完成')).toBeInTheDocument();
    });
    expect(backend.fakeYtDlp?.calls.filter((c) => c.action === 'download')).toHaveLength(1);

    const jobsBeforeDelete = (await (
      await fetch(`${backend.baseUrl}/api/jobs`)
    ).json()) as JobsListResponse;
    const job1Folder = jobsBeforeDelete.jobs.find((j) => j.videoId === 'uiTrans0001')!.output.videoFolder;

    await user.clear(urlInput);
    await user.type(urlInput, 'https://www.youtube.com/watch?v=uiPurge0002');
    await user.click(screen.getByRole('button', { name: '解析' }));

    await waitFor(() => {
      expect(screen.getByText('UI Delete Files Video')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    await waitFor(() => {
      expect(within(jobList).getByRole('article', { name: '任务 UI Delete Files Video' })).toBeInTheDocument();
      expect(
        within(within(jobList).getByRole('article', { name: '任务 UI Delete Files Video' })).getByText('已完成'),
      ).toBeInTheDocument();
    });

    const jobsWithTwo = (await (
      await fetch(`${backend.baseUrl}/api/jobs`)
    ).json()) as JobsListResponse;
    const job2Folder = jobsWithTwo.jobs.find((j) => j.videoId === 'uiPurge0002')!.output.videoFolder;

    const job1Card = within(jobList).getByRole('article', { name: '任务 UI Retry Translation Video' });
    await user.click(within(job1Card).getByRole('button', { name: '删除' }));

    const dialog1 = await screen.findByRole('dialog');
    const checkbox1 = within(dialog1).getByRole('checkbox', { name: /同时删除本地文件夹/ });
    expect(checkbox1).not.toBeChecked();

    await user.click(within(dialog1).getByRole('button', { name: '确认删除' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(
        within(jobList).queryByRole('article', { name: '任务 UI Retry Translation Video' }),
      ).not.toBeInTheDocument();
    });
    await expect(fs.access(job1Folder)).resolves.toBeUndefined();

    const job2Card = within(jobList).getByRole('article', { name: '任务 UI Delete Files Video' });
    await user.click(within(job2Card).getByRole('button', { name: '删除' }));

    const dialog2 = await screen.findByRole('dialog');
    const checkbox2 = within(dialog2).getByRole('checkbox', { name: /同时删除本地文件夹/ });
    expect(checkbox2).not.toBeChecked();
    await user.click(checkbox2);
    expect(checkbox2).toBeChecked();

    await user.click(within(dialog2).getByRole('button', { name: '确认删除' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(
        within(jobList).queryByRole('article', { name: '任务 UI Delete Files Video' }),
      ).not.toBeInTheDocument();
    });
    await expect(fs.access(job2Folder)).rejects.toThrow();
    await expect(fs.access(job1Folder)).resolves.toBeUndefined();
  });

  it('guards retry-translation when DeepSeek API Key is missing with Settings navigation, and allows cancelling the delete confirmation modal', async () => {
    const user = userEvent.setup();
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(
          `${outputBase}.en.srt`,
          '1\n00:00:01,000 --> 00:00:03,000\nNeed API key.\n',
          'utf8',
        );
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const backend = await createTestApp({ fakeYtDlp });
    harnesses.push(backend);

    const failStub = http.createServer((_req, res) => {
      res.statusCode = 402;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: { message: 'Insufficient Balance' } }));
    });
    rawServers.push(failStub);
    await listenOnFetchSafePort(failStub);
    const failStubUrl = `http://127.0.0.1:${boundPort(failStub)}`;

    await fetch(`${backend.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deepseek: { apiKey: 'sk-seed', baseUrl: failStubUrl },
      }),
    });
    const createdBody: unknown = await (
      await fetch(`${backend.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: {
            videoId: 'noKeyUi0001',
            canonicalUrl: 'https://www.youtube.com/watch?v=noKeyUi0001',
            originalUrl: 'https://www.youtube.com/watch?v=noKeyUi0001',
            strippedPlaylist: false,
            title: 'No Key Retry Guard',
            channel: 'BiReel Studio',
            thumbnailUrl: null,
            durationSeconds: 60,
            durationText: '01:00',
            qualities: [
              {
                height: 1080,
                label: '1080p',
                fps: 30,
                estimatedSizeBytes: null,
                estimatedSizeText: null,
              },
            ],
            defaultQualityHeight: 1080,
            subtitleTracks: [],
            defaultSubtitleTrackId: null,
          },
          qualityHeight: 1080,
          subtitleTrack: {
            id: 'manual:en',
            languageCode: 'en',
            languageName: '英语 (en)',
            origin: 'manual',
            isChinese: false,
          },
        }),
      })
    ).json();
    if (typeof createdBody !== 'object' || createdBody === null || !('id' in createdBody)) {
      throw new Error('expected the created Job in the response');
    }
    const createdId = createdBody.id;

    await waitFor(async () => {
      const res = await fetch(`${backend.baseUrl}/api/jobs`);
      const data = (await res.json()) as JobsListResponse;
      expect(data.jobs.find((j) => j.id === createdId)?.status).toBe('translation_failed');
    });

    await fetch(`${backend.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: '' } }),
    });

    render(<App apiBaseUrl={backend.baseUrl} />);

    const jobList = screen.getByRole('region', { name: '任务列表' });
    await waitFor(() => {
      expect(screen.getByText('环境就绪')).toBeInTheDocument();
      expect(within(jobList).getByText('No Key Retry Guard')).toBeInTheDocument();
      expect(screen.getByText(/未配置 API Key/)).toBeInTheDocument();
    });

    await user.click(within(jobList).getByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(jobList).getByText('No Key Retry Guard')).toBeInTheDocument();

    const jobCard = within(jobList).getByRole('article', { name: '任务 No Key Retry Guard' });
    expect(within(jobCard).getByRole('button', { name: '仅重试翻译' })).toBeDisabled();
    expect(within(jobCard).getByText(/尚未配置 DeepSeek API Key，无法重试翻译/)).toBeInTheDocument();
    await user.click(within(jobCard).getByRole('button', { name: /前往设置/ }));
    expect(await screen.findByLabelText(/DeepSeek API Key/)).toBeInTheDocument();
  });
});
