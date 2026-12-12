import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientProvider } from '../../src/client/ApiClientProvider.js';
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
  const harness = await loadedStore({ settings });
  const onNavigateSettings = vi.fn<() => void>();
  const user = userEvent.setup();
  render(
    <ApiClientProvider client={harness.api.client}>
      <AppStoreProvider store={harness.store}>
        <WorkbenchPage onNavigateSettings={onNavigateSettings} />
      </AppStoreProvider>
    </ApiClientProvider>,
  );

  await user.type(await screen.findByLabelText('YouTube 视频链接'), video.canonicalUrl);
  await user.click(screen.getByRole('button', { name: '解析' }));
  await waitFor(() => expect(harness.api.inspectVideo.calls).toHaveLength(1));
  harness.api.inspectVideo.last().resolve(video);
  await screen.findByRole('region', { name: '视频解析预览' });

  return { ...harness, user, onNavigateSettings };
}

function qualitySelect() {
  return screen.getByRole('combobox', { name: '视频清晰度' });
}

function subtitleSelect() {
  return screen.getByRole('combobox', { name: '字幕轨道' });
}

describe('VideoPreviewCard', () => {
  afterEach(() => {
    cleanup();
  });

  it('starts from the Source Video defaults and groups Subtitle Tracks by Subtitle Origin', async () => {
    await renderInspectedCard(makeSourceVideo());

    expect(qualitySelect()).toHaveTextContent('1080p · 30fps');
    expect(subtitleSelect()).toHaveTextContent('[人工] English');
    expect(screen.getByText('人工 1 条，自动生成 1 条；默认优先人工字幕。')).toBeInTheDocument();
    expect(screen.getByRole('status', { name: '字幕处理模式提示' })).toHaveTextContent('DeepSeek（deepseek-flash）');
    expect(screen.getByText('/downloads')).toBeInTheDocument();
  });

  it('falls back to video-only without subtitles and disables download without any Video Quality', async () => {
    await renderInspectedCard(
      makeSourceVideo({ subtitleTracks: [], defaultSubtitleTrackId: null, qualities: [], defaultQualityHeight: null }),
    );

    expect(subtitleSelect()).toHaveTextContent('不下载字幕（仅下载视频）');
    expect(screen.getByText('这个视频没有可用字幕，只能下载视频。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始下载' })).toBeDisabled();
  });

  it('blocks a translating download without a DeepSeek API Key until a Chinese Subtitle is chosen', async () => {
    const { api, user, onNavigateSettings } = await renderInspectedCard(makeSourceVideo(), noApiKeySettings);

    await user.click(screen.getByRole('button', { name: '开始下载' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('无法翻译非中文字幕');
    expect(api.createJob.calls).toHaveLength(0);
    await user.click(within(alert).getByRole('button', { name: '前往设置' }));
    expect(onNavigateSettings).toHaveBeenCalledOnce();

    await chooseOption(user, subtitleSelect(), /中文（简体）/);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.createJob.calls).toHaveLength(1));
    expect(api.createJob.last().args[0]).toMatchObject({
      qualityHeight: 1080,
      subtitleTrack: { id: 'auto:zh-Hans' },
    });
  });

  it('lets a video-only download through without a DeepSeek API Key once the missing-key error is shown', async () => {
    const { api, user } = await renderInspectedCard(makeSourceVideo(), noApiKeySettings);

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法翻译非中文字幕');

    await chooseOption(user, subtitleSelect(), '不下载字幕（仅下载视频）');
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.createJob.calls).toHaveLength(1));
    expect(api.createJob.last().args[0]).toMatchObject({ subtitleTrack: null });
  });

  it('shows a createJob failure and clears it when the Video Quality or Subtitle Track changes', async () => {
    const { api, user } = await renderInspectedCard(makeSourceVideo());

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.createJob.calls).toHaveLength(1));
    api.createJob.last().reject(new Error('下载目录不可写'));

    expect(await screen.findByRole('alert')).toHaveTextContent('下载目录不可写');
    expect(screen.getByRole('region', { name: '视频解析预览' })).toBeInTheDocument();

    await chooseOption(user, qualitySelect(), /720p/);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: '开始下载' }));
    await waitFor(() => expect(api.createJob.calls).toHaveLength(2));
    api.createJob.last().reject(new Error('下载目录不可写'));
    await screen.findByRole('alert');

    await chooseOption(user, subtitleSelect(), /中文（简体）/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('creates the Job with the chosen Video Quality and Subtitle Track and clears the preview', async () => {
    const video = makeSourceVideo();
    const { api, user } = await renderInspectedCard(video);

    await chooseOption(user, qualitySelect(), /720p/);
    await chooseOption(user, subtitleSelect(), '不下载字幕（仅下载视频）');
    await user.click(screen.getByRole('button', { name: '开始下载' }));

    await waitFor(() => expect(api.createJob.calls).toHaveLength(1));
    expect(api.createJob.last().args[0]).toEqual({ video, qualityHeight: 720, subtitleTrack: null });
    api.createJob.last().resolve(makeJob('job-vpc-1', 'queued_download', 1));
    await waitFor(() => expect(screen.queryByRole('region', { name: '视频解析预览' })).toBeNull());
  });
});
