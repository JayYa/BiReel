import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppStoreProvider } from '../../src/client/appStore/index.js';
import { WorkbenchPage } from '../../src/client/components/WorkbenchPage.js';
import type { PublicSettings, SourceVideo } from '../../src/shared/types.js';
import { loadedStore } from '../helpers/appStoreHarness.js';
import {
  makeJob,
  makeSettings,
  makeSourceVideo,
  makeUnconfiguredTranslationSettings,
} from '../helpers/fakeAppStoreApi.js';
import { chooseOption } from '../helpers/uiSelect.js';

const noApiKeySettings = makeUnconfiguredTranslationSettings();

async function renderInspectedCard(video: SourceVideo, settings: PublicSettings = makeSettings()) {
  const harness = await loadedStore({
    settings,
    jobs: { jobs: [{ ...makeJob('job-vpc-1', 'inspected', 1), sourceVideo: video }], revision: 1 },
  });
  const onNavigateSettings = vi.fn<() => void>();
  const user = userEvent.setup();
  render(
    <AppStoreProvider store={harness.store}>
      <WorkbenchPage onNavigateSettings={onNavigateSettings} />
    </AppStoreProvider>,
  );

  await screen.findByRole('region', { name: '视频解析预览' });

  return { ...harness, user, onNavigateSettings };
}

function qualitySelect() {
  return screen.getByRole('combobox', { name: '视频清晰度' });
}

function subtitleSelect() {
  return screen.getByRole('combobox', { name: '字幕轨道' });
}

describe('Configuring an inspected Job', () => {
  afterEach(() => {
    cleanup();
  });

  it('starts from the Source Video defaults and groups Subtitle Tracks by Subtitle Origin', async () => {
    await renderInspectedCard(makeSourceVideo());

    expect(qualitySelect()).toHaveTextContent('1080p · 30fps');
    expect(subtitleSelect()).toHaveTextContent('[人工] English');
    expect(screen.getByRole('textbox', { name: 'YouTube 视频链接' })).toBeVisible();
    expect(subtitleSelect()).toHaveAccessibleDescription('使用 DeepSeek 生成双语字幕');
    expect(screen.queryByText('/downloads')).toBeNull();
    expect(screen.queryByText('vidDemo0001')).toBeNull();
    expect(screen.queryByText(/自动搭配最佳音轨/)).toBeNull();
  });

  it('falls back to video-only without subtitles and disables download without any Video Quality', async () => {
    await renderInspectedCard(
      makeSourceVideo({ subtitleTracks: [], defaultSubtitleTrackId: null, qualities: [], defaultQualityHeight: null }),
    );

    expect(subtitleSelect()).toHaveTextContent('无可用字幕（仅下载视频）');
    expect(screen.getByRole('button', { name: '开始下载' })).toBeDisabled();
  });

  it('blocks a translating download without a DeepSeek API Key until a Chinese Subtitle is chosen', async () => {
    const { api, user, onNavigateSettings } = await renderInspectedCard(makeSourceVideo(), noApiKeySettings);

    expect(screen.queryByRole('button', { name: '开始下载' })).toBeNull();
    expect(screen.getByText(/也可以选择中文字幕/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: '配置翻译' }));
    expect(api.startDownload.calls).toHaveLength(0);
    expect(onNavigateSettings).toHaveBeenCalledOnce();

    await chooseOption(user, subtitleSelect(), /中文（简体）/);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.startDownload.calls).toHaveLength(1));
    expect(api.startDownload.last().args[1]).toMatchObject({
      qualityHeight: 1080,
      subtitleTrackId: 'auto:zh-Hans',
    });
  });

  it('lets a video-only download through without a DeepSeek API Key', async () => {
    const { api, user } = await renderInspectedCard(makeSourceVideo(), noApiKeySettings);

    expect(screen.getByRole('button', { name: '配置翻译' })).toBeEnabled();

    await chooseOption(user, subtitleSelect(), '不下载字幕（仅下载视频）');
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.startDownload.calls).toHaveLength(1));
    expect(api.startDownload.last().args[1]).toMatchObject({ subtitleTrackId: null });
  });

  it('ignores a late download error after the Video Quality changes', async () => {
    const { api, user } = await renderInspectedCard(makeSourceVideo());
    const start = screen.getByRole('button', { name: '开始下载' });
    await user.click(start);
    await chooseOption(user, qualitySelect(), /720p/);
    api.startDownload.last().reject(new Error('下载目录不可写'));
    await waitFor(() => expect(start).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a download failure and clears it when the Video Quality or Subtitle Track changes', async () => {
    const { api, user } = await renderInspectedCard(makeSourceVideo());

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.startDownload.calls).toHaveLength(1));
    api.startDownload.last().reject(new Error('下载目录不可写'));

    expect(await screen.findByRole('alert')).toHaveTextContent('下载目录不可写');
    expect(screen.getByRole('region', { name: '视频解析预览' })).toBeInTheDocument();

    await chooseOption(user, qualitySelect(), /720p/);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.startDownload.calls).toHaveLength(2));
    api.startDownload.last().reject(new Error('下载目录不可写'));
    await screen.findByRole('alert');

    await chooseOption(user, subtitleSelect(), /中文（简体）/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('starts the existing Job with the chosen Video Quality and Subtitle Track and clears the preview', async () => {
    const video = makeSourceVideo();
    const { api, user } = await renderInspectedCard(video);

    await chooseOption(user, qualitySelect(), /720p/);
    await chooseOption(user, subtitleSelect(), '不下载字幕（仅下载视频）');
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    await waitFor(() => expect(api.startDownload.calls).toHaveLength(1));
    expect(api.startDownload.last().args[1]).toEqual({ qualityHeight: 720, subtitleTrackId: null });
    api.startDownload.last().resolve(makeJob('job-vpc-1', 'queued_download', 2));
    await waitFor(() => expect(screen.queryByRole('region', { name: '视频解析预览' })).toBeNull());
  });
});

describe('Workbench submission feedback', () => {
  afterEach(cleanup);
  it('keeps a late failure and retries it without touching the next URL', async () => {
    const { api, store } = await loadedStore();
    const user = userEvent.setup();
    render(
      <AppStoreProvider store={store}>
        <WorkbenchPage onNavigateSettings={vi.fn<() => void>()} />
      </AppStoreProvider>,
    );
    const input = screen.getByRole('textbox');
    const first = 'https://youtu.be/jlVid000001';
    const second = 'https://youtu.be/vidDemo0001';
    await user.paste(first);
    expect(input).toHaveFocus();
    expect(input).toHaveValue(first);
    await user.keyboard('{Enter}');
    await user.paste(second);
    api.createJob.last().reject(new Error('网络中断'));
    expect(await screen.findByRole('alert')).toHaveTextContent(first);
    expect(input).toHaveValue(second);
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(api.createJob.last().args[0]).toEqual({ url: first });
    expect(input).toHaveValue(second);
    api.createJob.last().reject(new Error('网络中断'));
    await screen.findByRole('alert');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: '编辑链接' }));
    expect(input).toHaveValue(first);
    expect(input).toHaveFocus();
  });
  it('locates an existing preview only after the user chooses to view it', async () => {
    const { user, api } = await renderInspectedCard(makeSourceVideo());
    const preview = screen.getByRole('region', { name: '视频解析预览' });
    await user.paste('https://youtu.be/jlVid000001');
    await user.keyboard('{Enter}');
    const view = await screen.findByRole('button', { name: '查看' });
    expect(preview).not.toHaveFocus();
    expect(api.createJob.calls).toHaveLength(0);
    await user.click(view);
    expect(preview).toHaveFocus();
  });
});
