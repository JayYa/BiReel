import fs from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { isRecord } from '../../src/shared/guards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { startGatedProxy } from '../helpers/gatedProxy.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { makeEnglishTrack, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { createTestApp, type TestAppHarness } from '../helpers/testEnv.js';

function videoMetadata(videoId: string, title: string): string {
  return JSON.stringify({
    id: videoId,
    title,
    channel: 'Test Channel',
    duration: 60,
    formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 1_000_000 }],
    subtitles: {},
    automatic_captions: {},
  });
}

async function saveSettings(harness: TestAppHarness, patch: object): Promise<void> {
  const res = await fetch(`${harness.baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  expect(res.status).toBe(200);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function relayWithRewrittenMessage(
  targetBaseUrl: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rewrittenMessage: string,
): void {
  void (async () => {
    const body = await readBody(req);
    const upstream = await fetch(`${targetBaseUrl}${req.url ?? ''}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: body.length > 0 ? body : undefined,
    });
    const data: unknown = await upstream.json();
    const rewritten = !upstream.ok && isRecord(data) ? { ...data, error: rewrittenMessage } : data;
    res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(rewritten));
  })().catch(() => res.destroy());
}

describe('Workbench: 前往设置 follows the error code, not the message wording', () => {
  const { harnesses, rawServers } = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('offers 前往设置 on the preview card when the default download directory is invalid, even if the message never mentions settings', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: videoMetadata('badDir00001', 'Bad Dir Video') }) }),
    });
    harnesses.push(backend);
    const notADirectory = path.join(backend.dataDir, 'not-a-directory.txt');
    await fs.writeFile(notADirectory, 'file', 'utf8');
    await saveSettings(backend, { defaultDownloadDir: notADirectory });
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'POST' || req.url !== '/api/jobs') return false;
      relayWithRewrittenMessage(backend.baseUrl, req, res, '默认下载目录不可用。');
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://www.youtube.com/watch?v=badDir00001');
    const inspectButton = screen.getByRole('button', { name: '解析' });
    await waitFor(() => expect(inspectButton).toBeEnabled());
    await user.click(inspectButton);
    expect(await screen.findByText('Bad Dir Video')).toBeInTheDocument();
    const startButton = screen.getByRole('button', { name: '开始下载' });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);

    const previewCard = screen.getByRole('region', { name: '视频解析预览' });
    const alert = await within(previewCard).findByRole('alert');
    expect(alert).toHaveTextContent('默认下载目录不可用。');
    await user.click(within(alert).getByRole('button', { name: /前往设置/ }));
    expect(await screen.findByLabelText('默认下载路径')).toBeInTheDocument();
  });

  it('offers 前往设置 on the Job card when the server rejects retry translation for a missing DeepSeek key, even if the message never mentions settings', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      jobs: ({ defaultDownloadDir }) => {
        const job = makeSeedJob({
          id: 'job-no-key',
          videoId: 'noKeyRetry1',
          title: 'Server Key Guard',
          status: 'translation_failed',
          subtitleTrack: makeEnglishTrack(),
          errorMessage: '翻译失败：网络错误',
          defaultDownloadDir,
        });
        const sourceSubtitlePath = path.join(job.output.videoFolder ?? defaultDownloadDir, 'Server Key Guard.en.vtt');
        return [{ ...job, output: { ...job.output, sourceSubtitlePath } }];
      },
    });
    harnesses.push(backend);
    await saveSettings(backend, { deepseek: { apiKey: 'sk-before-removal' } });
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'POST' || !req.url?.endsWith('/retry-translation')) return false;
      relayWithRewrittenMessage(backend.baseUrl, req, res, '缺少 DeepSeek API Key。');
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    const retryBtn = await within(jobList).findByRole('button', { name: '仅重试翻译' });
    await waitFor(() => expect(retryBtn).toBeEnabled());
    await saveSettings(backend, { deepseek: { apiKey: '' } });
    await user.click(retryBtn);

    const jobCard = within(jobList).getByRole('article', { name: '任务 Server Key Guard' });
    expect(await within(jobCard).findByText('缺少 DeepSeek API Key。')).toBeInTheDocument();
    await user.click(within(jobCard).getByRole('button', { name: /前往设置/ }));
    expect(await screen.findByLabelText(/DeepSeek API Key/)).toBeInTheDocument();
  });

  it('does not offer 前往设置 for a JOB_CHANGED rejection, even if its message mentions settings', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'job-changed',
          videoId: 'jobChanged1',
          title: 'Changed Job',
          status: 'download_failed',
          errorMessage: '下载失败：网络错误',
          defaultDownloadDir,
        }),
      ],
    });
    harnesses.push(backend);
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'POST' || !req.url?.endsWith('/retry-download')) return false;
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '任务状态已变化，请刷新后重试（无需修改设置）', code: 'JOB_CHANGED' }));
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    const retryButton = await within(jobList).findByRole('button', { name: '重试下载' });
    await waitFor(() => expect(retryButton).toBeEnabled());
    await user.click(retryButton);

    const jobCard = within(jobList).getByRole('article', { name: '任务 Changed Job' });
    expect(await within(jobCard).findByText('任务状态已变化，请刷新后重试（无需修改设置）')).toBeInTheDocument();
    expect(within(jobCard).queryByRole('button', { name: /前往设置/ })).not.toBeInTheDocument();
  });

  it('shows the message of an error whose code this client does not know, without offering 前往设置', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      jobs: ({ defaultDownloadDir }) => [
        makeSeedJob({
          id: 'job-future-code',
          videoId: 'futureCode1',
          title: 'Future Code Job',
          status: 'download_failed',
          errorMessage: '下载失败：网络错误',
          defaultDownloadDir,
        }),
      ],
    });
    harnesses.push(backend);
    const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
      if (req.method !== 'POST' || !req.url?.endsWith('/retry-download')) return false;
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: '新版服务器才有的错误，请前往设置', code: 'CODE_FROM_A_NEWER_SERVER' }));
      return true;
    });

    render(<App apiBaseUrl={proxyUrl} />);
    const jobList = screen.getByRole('region', { name: '任务列表' });
    const retryButton = await within(jobList).findByRole('button', { name: '重试下载' });
    await waitFor(() => expect(retryButton).toBeEnabled());
    await user.click(retryButton);

    const jobCard = within(jobList).getByRole('article', { name: '任务 Future Code Job' });
    expect(await within(jobCard).findByText('新版服务器才有的错误，请前往设置')).toBeInTheDocument();
    expect(within(jobCard).queryByRole('button', { name: /前往设置/ })).not.toBeInTheDocument();
  });
});
