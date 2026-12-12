import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../src/client/api.js';
import { createJobDraft, NO_SUBTITLE_VALUE } from '../../src/client/jobDraft/index.js';
import type { PublicSettings } from '../../src/shared/types.js';
import { loadedStore } from '../helpers/appStoreHarness.js';
import {
  makeJob,
  makeSettings,
  makeSourceVideo,
  makeUnconfiguredTranslationSettings,
} from '../helpers/fakeAppStoreApi.js';

async function setupDraft(settings: PublicSettings = makeSettings()) {
  const harness = await loadedStore({ settings });
  const draft = createJobDraft({ appStore: harness.store, api: harness.api.client });
  return { ...harness, draft };
}

describe('JobDraft', () => {
  it('rejects an empty URL and clears the inspection error once the user edits the URL', async () => {
    const { api, draft } = await setupDraft();
    const listener = vi.fn<() => void>();
    draft.subscribe(listener);

    await draft.inspect();
    expect(draft.getSnapshot().inspectError?.message).toBe('请输入 YouTube 视频链接');
    expect(api.inspectVideo.calls).toHaveLength(0);

    listener.mockClear();
    await draft.inspect();
    expect(listener).toHaveBeenCalledTimes(1);

    draft.setUrlInput('https://youtu.be/abc');
    expect(draft.getSnapshot().inspectError).toBeNull();
    expect(draft.getSnapshot().urlInput).toBe('https://youtu.be/abc');
  });

  it('populates preview defaults from the inspected Source Video and AppStore settings', async () => {
    const { api, draft } = await setupDraft(
      makeSettings({
        defaultDownloadDir: '/media/videos',
        deepseek: {
          hasApiKey: true,
          apiKeyMasked: 'sk-****',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-v3',
        },
      }),
    );
    const video = makeSourceVideo();

    draft.setUrlInput('  https://youtu.be/vidDemo0001  ');
    const inspecting = draft.inspect();
    expect(api.inspectVideo.last().args).toEqual(['https://youtu.be/vidDemo0001']);
    api.inspectVideo.last().resolve(video);
    await inspecting;

    const { preview } = draft.getSnapshot();
    expect(preview).toMatchObject({
      inspectionId: 1,
      video,
      selectedQualityHeight: '1080',
      selectedSubtitleId: 'manual:en',
      selectedTrack: { id: 'manual:en' },
      missingApiKey: null,
      deepseekModel: 'deepseek-v3',
      downloadRootLabel: '/media/videos',
      submitError: null,
    });
  });

  it('handles a Source Video without any Video Quality or Subtitle Track and refuses to create a Job without a Video Quality', async () => {
    const { api, draft } = await setupDraft();
    const emptyVideo = makeSourceVideo({
      qualities: [],
      defaultQualityHeight: null,
      subtitleTracks: [],
      defaultSubtitleTrackId: null,
    });

    draft.setUrlInput('https://youtu.be/empty');
    const inspecting = draft.inspect();
    api.inspectVideo.last().resolve(emptyVideo);
    await inspecting;

    expect(draft.getSnapshot().preview).toMatchObject({
      selectedQualityHeight: '',
      selectedSubtitleId: NO_SUBTITLE_VALUE,
      selectedTrack: null,
    });
    await draft.submit();
    expect(api.createJob.calls).toHaveLength(0);
  });

  it('ignores stale overlapping inspection completions and failures', async () => {
    const { api, draft } = await setupDraft();
    const videoA = makeSourceVideo({ videoId: 'vidA', title: 'Video A' });
    const videoB = makeSourceVideo({ videoId: 'vidB', title: 'Video B' });

    draft.setUrlInput('https://youtu.be/vidA');
    const inspectA = draft.inspect();
    const callA = api.inspectVideo.last();

    draft.setUrlInput('https://youtu.be/vidB');
    const inspectB = draft.inspect();
    const callB = api.inspectVideo.last();

    callB.resolve(videoB);
    await inspectB;
    expect(draft.getSnapshot().preview?.video.videoId).toBe('vidB');

    callA.resolve(videoA);
    await inspectA;
    expect(draft.getSnapshot().preview?.video.videoId).toBe('vidB');
    expect(draft.getSnapshot().preview?.inspectionId).toBe(1);

    draft.setUrlInput('https://youtu.be/vidC');
    const inspectC = draft.inspect();
    const callC = api.inspectVideo.last();

    draft.setUrlInput('https://youtu.be/vidD');
    const inspectD = draft.inspect();
    const callD = api.inspectVideo.last();

    callD.resolve(videoA);
    await inspectD;
    callC.reject(new ApiRequestError('stale failure', { code: 'INTERNAL_ERROR' }));
    await inspectC;

    expect(draft.getSnapshot().preview?.video.videoId).toBe('vidA');
    expect(draft.getSnapshot().inspectError).toBeNull();
  });

  it('keeps the previous preview when the latest inspection fails', async () => {
    const { api, draft } = await setupDraft();
    const videoA = makeSourceVideo({ videoId: 'vidA', title: 'Video A' });

    draft.setUrlInput('https://youtu.be/vidA');
    const first = draft.inspect();
    api.inspectVideo.last().resolve(videoA);
    await first;

    draft.setUrlInput('https://youtu.be/broken');
    const second = draft.inspect();
    api.inspectVideo.last().reject(
      new ApiRequestError('未找到 yt-dlp', {
        code: 'YT_DLP_FAILURE',
        failure: { kind: 'yt_dlp_missing', message: '未找到 yt-dlp', hint: '请前往设置配置 yt-dlp' },
      }),
    );
    await second;

    expect(draft.getSnapshot().preview?.video.videoId).toBe('vidA');
    expect(draft.getSnapshot().inspectError).toMatchObject({
      message: '未找到 yt-dlp',
      hint: '请前往设置配置 yt-dlp',
      needsSettingsFix: true,
    });
  });

  it('blocks translating submission without a DeepSeek key and clears the block once settings are configured', async () => {
    const { api, draft, store } = await setupDraft(makeUnconfiguredTranslationSettings());
    const video = makeSourceVideo();

    draft.setUrlInput('https://youtu.be/vidA');
    const inspecting = draft.inspect();
    api.inspectVideo.last().resolve(video);
    await inspecting;

    expect(draft.getSnapshot().preview?.missingApiKey?.code).toBe('MISSING_DEEPSEEK_API_KEY');
    await draft.submit();
    expect(draft.getSnapshot().preview?.submitError).toMatchObject({
      needsSettingsFix: true,
    });
    expect(api.createJob.calls).toHaveLength(0);

    const saving = store.saveSettings({ deepseek: { apiKey: 'sk-live' } });
    api.updateSettings.last().resolve(
      makeSettings({
        translationConfigured: true,
        deepseek: {
          hasApiKey: true,
          apiKeyMasked: 'sk-****',
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-chat',
        },
      }),
    );
    await saving;

    expect(draft.getSnapshot().preview?.missingApiKey).toBeNull();
    expect(draft.getSnapshot().preview?.submitError).toBeNull();
    expect(draft.getSnapshot().preview?.deepseekModel).toBe('deepseek-chat');

    const submitting = draft.submit();
    api.createJob.last().resolve(makeJob('job-1', 'queued_download', 1));
    await submitting;
    expect(draft.getSnapshot().preview).toBeNull();
    expect(draft.getSnapshot().urlInput).toBe('');
  });

  it('clears the Job creation failure when the Video Quality or Subtitle Track changes', async () => {
    const { api, draft } = await setupDraft();
    draft.setUrlInput('https://youtu.be/vidA');
    const inspecting = draft.inspect();
    api.inspectVideo.last().resolve(makeSourceVideo());
    await inspecting;

    const submitting = draft.submit();
    api.createJob.last().reject(new Error('下载目录不可写'));
    await submitting;
    expect(draft.getSnapshot().preview?.submitError?.message).toBe('下载目录不可写');

    draft.selectQualityHeight('720');
    expect(draft.getSnapshot().preview?.selectedQualityHeight).toBe('720');
    expect(draft.getSnapshot().preview?.submitError).toBeNull();

    const secondSubmit = draft.submit();
    api.createJob.last().reject(new Error('仍然不可写'));
    await secondSubmit;
    expect(draft.getSnapshot().preview?.submitError?.message).toBe('仍然不可写');

    draft.selectSubtitleId(NO_SUBTITLE_VALUE);
    expect(draft.getSnapshot().preview?.selectedTrack).toBeNull();
    expect(draft.getSnapshot().preview?.submitError).toBeNull();
  });

  it('ignores stale submit success and failure after a newer inspection replaces the preview', async () => {
    const { api, draft } = await setupDraft();
    const videoA = makeSourceVideo({ videoId: 'vidA', title: 'Video A' });
    const videoB = makeSourceVideo({ videoId: 'vidB', title: 'Video B' });
    const videoC = makeSourceVideo({ videoId: 'vidC', title: 'Video C' });

    draft.setUrlInput('https://youtu.be/vidA');
    const inspectA = draft.inspect();
    api.inspectVideo.last().resolve(videoA);
    await inspectA;

    const submitA = draft.submit();
    const createA = api.createJob.last();

    draft.setUrlInput('https://youtu.be/vidB');
    const inspectB = draft.inspect();
    api.inspectVideo.last().resolve(videoB);
    await inspectB;

    createA.resolve(makeJob('job-a', 'queued_download', 1));
    await submitA;
    expect(draft.getSnapshot().preview?.video.videoId).toBe('vidB');
    expect(draft.getSnapshot().urlInput).toBe('https://youtu.be/vidB');

    const submitB = draft.submit();
    const createB = api.createJob.last();

    draft.setUrlInput('https://youtu.be/vidC');
    const inspectC = draft.inspect();
    api.inspectVideo.last().resolve(videoC);
    await inspectC;

    createB.reject(new Error('stale create error'));
    await submitB;
    expect(draft.getSnapshot().preview?.video.videoId).toBe('vidC');
    expect(draft.getSnapshot().preview?.submitError).toBeNull();
  });

  it('stops notifying and ignores in-flight results after dispose', async () => {
    const { api, draft } = await setupDraft();
    const listener = vi.fn<() => void>();
    draft.subscribe(listener);

    draft.setUrlInput('https://youtu.be/vidA');
    const inspecting = draft.inspect();
    listener.mockClear();

    draft.dispose();
    api.inspectVideo.last().resolve(makeSourceVideo());
    await inspecting;

    expect(listener).not.toHaveBeenCalled();
    expect(draft.getSnapshot().preview).toBeNull();
  });
});
