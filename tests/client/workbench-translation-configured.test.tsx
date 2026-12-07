import path from 'node:path';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import { isPublicSettings } from '../../src/shared/payloadGuards.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { startGatedProxy } from '../helpers/gatedProxy.js';
import { makeSeedJob } from '../helpers/jobFixtures.js';
import { makeEnglishTrack, trackLifecycleResources } from '../helpers/lifecycleJobs.js';
import { readJson } from '../helpers/narrow.js';
import { createTestApp } from '../helpers/testEnv.js';
import { chooseOption } from '../helpers/uiSelect.js';
import { clickWhenEnabled } from '../helpers/uiActions.js';

const MISSING_KEY_HINT = /尚未配置 DeepSeek API Key，提交非中文字幕翻译前请先完成配置/;
const RETRY_BLOCKED_HINT = /尚未配置 DeepSeek API Key，无法重试翻译/;

function videoMetadata(videoId: string, title: string): string {
  return JSON.stringify({
    id: videoId,
    title,
    channel: 'Test Channel',
    duration: 60,
    language: 'en',
    formats: [{ format_id: '137', ext: 'mp4', vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 1_000_000 }],
    subtitles: {
      en: [{ ext: 'vtt', name: 'English' }],
      'zh-Hans': [{ ext: 'vtt', name: 'Chinese (Simplified)' }],
    },
    automatic_captions: {},
  });
}

async function startWorkbenchWith(
  { harnesses, rawServers }: ReturnType<typeof trackLifecycleResources>,
  translationConfigured: boolean,
): Promise<string> {
  const backend = await createTestApp({
    fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: videoMetadata('cfgFlag0001', 'Config Flag Video') }) }),
    jobs: ({ defaultDownloadDir }) => {
      const job = makeSeedJob({
        id: 'job-retry-translation',
        videoId: 'cfgFlagJob1',
        title: 'Retry Translation Flag',
        status: 'translation_failed',
        subtitleTrack: makeEnglishTrack(),
        errorMessage: '翻译失败：网络错误',
        defaultDownloadDir,
      });
      const sourceSubtitlePath = path.join(
        job.output.videoFolder ?? defaultDownloadDir,
        'Retry Translation Flag.en.vtt',
      );
      return [{ ...job, output: { ...job.output, sourceSubtitlePath } }];
    },
  });
  harnesses.push(backend);
  const proxyUrl = await startGatedProxy(rawServers, backend.baseUrl, (req, res) => {
    if (req.method !== 'GET' || req.url !== '/api/settings') return false;
    void (async () => {
      const upstream = await fetch(`${backend.baseUrl}/api/settings`);
      const data = await readJson(upstream, isPublicSettings);
      const rewritten = {
        ...data,
        translationConfigured,
        deepseek: { ...data.deepseek, hasApiKey: !translationConfigured },
      };
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rewritten));
    })().catch(() => res.destroy());
    return true;
  });
  return proxyUrl;
}

async function inspectVideo(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('YouTube 视频链接'), 'https://www.youtube.com/watch?v=cfgFlag0001');
  await clickWhenEnabled(user, screen.getByRole('button', { name: '解析' }));
  expect(await screen.findByText('Config Flag Video')).toBeInTheDocument();
  return screen.getByRole('region', { name: '视频解析预览' });
}

describe('Workbench reads translation configured only from the server', () => {
  const resources = trackLifecycleResources();

  afterEach(() => {
    cleanup();
  });

  it('warns about missing translation and blocks 仅重试翻译 when translationConfigured is false, but not for a Chinese Subtitle Track', async () => {
    const user = userEvent.setup();
    render(<App apiBaseUrl={await startWorkbenchWith(resources, false)} />);
    await screen.findByRole('button', { name: '翻译未配置' });

    const jobList = screen.getByRole('region', { name: '任务列表' });
    const jobCard = await within(jobList).findByRole('article', { name: '任务 Retry Translation Flag' });
    await waitFor(() => {
      expect(within(jobCard).getByRole('button', { name: '仅重试翻译' })).toBeDisabled();
    });
    expect(within(jobCard).getByText(RETRY_BLOCKED_HINT)).toBeInTheDocument();

    const previewCard = await inspectVideo(user);
    await chooseOption(user, screen.getByRole('combobox', { name: '字幕轨道' }), /人工.*\(en\)/);
    expect(within(previewCard).getByText(MISSING_KEY_HINT)).toBeInTheDocument();

    await chooseOption(user, screen.getByRole('combobox', { name: '字幕轨道' }), /人工.*\(zh-Hans\)/);
    expect(within(previewCard).queryByText(MISSING_KEY_HINT)).not.toBeInTheDocument();
  });

  it('offers translation and 仅重试翻译 when translationConfigured is true', async () => {
    const user = userEvent.setup();
    render(<App apiBaseUrl={await startWorkbenchWith(resources, true)} />);
    await screen.findByRole('button', { name: '翻译未配置' });

    const jobList = screen.getByRole('region', { name: '任务列表' });
    const jobCard = await within(jobList).findByRole('article', { name: '任务 Retry Translation Flag' });
    expect(within(jobCard).getByRole('button', { name: '仅重试翻译' })).toBeEnabled();
    expect(within(jobCard).queryByText(RETRY_BLOCKED_HINT)).not.toBeInTheDocument();

    const previewCard = await inspectVideo(user);
    await chooseOption(user, screen.getByRole('combobox', { name: '字幕轨道' }), /人工.*\(en\)/);
    expect(within(previewCard).queryByText(MISSING_KEY_HINT)).not.toBeInTheDocument();
  });
});
