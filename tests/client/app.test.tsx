import { bilingualJob, chineseJob, fakeFfmpeg, videoOnlyJob } from '../helpers/fakeFfmpeg.js';
import { required } from '../helpers/narrow.js';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { clickWhenEnabled, expandSettingsChecklist } from '../helpers/uiActions.js';
import { App } from '../../src/client/App.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { instanceOf } from '../helpers/narrow.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { binaryNotFound } from '../helpers/fakeManagedBinaries.js';
import { createFakeYtDlp, NO_SUBTITLE_VIDEO_JSON } from '../helpers/fakeYtDlp.js';
import { createDeferred } from '../helpers/lifecycleJobs.js';

const SOURCE_VIDEO_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

describe('BiReel React UI integration (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  it.each([
    ['bilingual', bilingualJob],
    ['Chinese', chineseJob],
  ] as const)('burns %s subtitles and displays progress only during export', async (_, seed) => {
    const { hostPlatform, calls } = fakeFfmpeg('opus');
    const backend = await createTestApp({
      hostPlatform,
      jobs: ({ defaultDownloadDir }) => [seed(defaultDownloadDir)],
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    const burn = await screen.findByRole('button', { name: '烧录硬字幕' });
    expect(screen.queryByText('导出')).toBeNull();
    await clickWhenEnabled(userEvent.setup(), burn);
    await screen.findByText('2.5x · 剩余 00:12');
    expect(screen.getByRole('progressbar', { name: '导出进度' })).toHaveAttribute('aria-valuenow', '50');
    const { args, child } = required(calls[0]);
    expect(args).toEqual(expect.arrayContaining(['aac', 'aac_low', '48000', '320k', '-ac', '2']));
    child.finish(0);
    expect(await screen.findByRole('button', { name: '重新烧录' })).toBeVisible();
    expect(screen.getByText('已导出')).toBeVisible();
    expect(screen.queryByText('导出')).toBeNull();
  });
  it.each([true, false])('offers retry and folder access after interrupted export (subtitle %s)', async (subtitled) => {
    const { hostPlatform, calls } = fakeFfmpeg();
    const backend = await createTestApp({
      hostPlatform,
      jobs: ({ defaultDownloadDir }) => {
        const job = bilingualJob(defaultDownloadDir);
        job.status = 'exporting';
        if (!subtitled) {
          job.subtitleTrack = null;
          job.output.bilingualSubtitlePath = null;
        }
        return [job];
      },
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    expect(await screen.findByText(/导出中断/)).toBeVisible();
    expect(screen.getByRole('button', { name: '打开文件夹' })).toBeEnabled();
    const retry = screen.getByRole('button', { name: subtitled ? '重试烧录' : '重试导出' });
    expect(retry).toBeEnabled();
    if (subtitled) {
      const user = userEvent.setup();
      await clickWhenEnabled(user, retry);
      await screen.findByText('2.5x · 剩余 00:12');
      required(calls[0]).child.finish(1);
      expect(await screen.findByText(/ffmpeg 退出码 1/)).toBeVisible();
      await clickWhenEnabled(user, screen.getByRole('button', { name: '重试烧录' }));
      await screen.findByText('2.5x · 剩余 00:12');
      await clickWhenEnabled(user, screen.getByRole('button', { name: '取消' }));
      expect(await screen.findByRole('button', { name: '烧录硬字幕' })).toBeVisible();
    }
  });
  it.each([
    ['h264, yuv420p', 'copy'],
    ['vp9, yuv420p', 'libx264'],
  ])('retries %s export without subtitles', async (video, codec) => {
    const { hostPlatform, calls } = fakeFfmpeg('aac', video);
    const backend = await createTestApp({
      hostPlatform,
      jobs: ({ defaultDownloadDir }) => [videoOnlyJob(defaultDownloadDir)],
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    const user = userEvent.setup();
    await clickWhenEnabled(user, await screen.findByRole('button', { name: '导出视频' }));
    await screen.findByText('2.5x · 剩余 00:12');
    required(calls[0]).child.finish(1);
    await clickWhenEnabled(user, await screen.findByRole('button', { name: '重试导出' }));
    await screen.findByText('2.5x · 剩余 00:12');
    const { args, child } = required(calls[1]);
    expect(args[args.indexOf('-c:v') + 1]).toBe(codec);
    child.finish(0);
    expect(await screen.findByRole('button', { name: '重新导出' })).toBeVisible();
    expect(screen.getByText('已导出')).toBeVisible();
  });
  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (stubs.length > 0) {
      await stubs.pop()?.close();
    }
  });

  it('keeps the cleared input and the inspected Source Video on 工作台 after visiting 设置', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: NO_SUBTITLE_VIDEO_JSON }) }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    expect(await screen.findByRole('button', { name: '翻译未配置' })).toBeInTheDocument();

    await user.type(screen.getByLabelText('YouTube 视频链接'), SOURCE_VIDEO_URL);
    await user.click(screen.getByRole('button', { name: '解析' }));
    expect(await screen.findByText('Silent Nature Footage')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '工作台' }));

    expect(instanceOf(screen.getByLabelText('YouTube 视频链接'), HTMLInputElement).value).toBe('');
    expect(screen.getByText('Silent Nature Footage')).toBeVisible();
  });

  it('shows a Source Video whose inspection finished while 设置 was open once the user returns to 工作台', async () => {
    const user = userEvent.setup();
    const inspectGate = createDeferred();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: async () => {
          await inspectGate.promise;
          return { stdout: NO_SUBTITLE_VIDEO_JSON };
        },
      }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    expect(await screen.findByRole('button', { name: '翻译未配置' })).toBeInTheDocument();

    await user.type(screen.getByLabelText('YouTube 视频链接'), SOURCE_VIDEO_URL);
    await user.click(screen.getByRole('button', { name: '解析' }));
    await user.click(screen.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();

    inspectGate.resolve();
    expect(await screen.findByText('Silent Nature Footage')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: '工作台' }));

    expect(screen.getByText('Silent Nature Footage')).toBeVisible();
  });

  it('warns about missing libass without blocking inspection', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({ binaries: { filters: async () => ' ... scale V->V' } });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);
    await screen.findByRole('button', { name: '翻译未配置 · 缺少 libass' });
    expect(screen.queryByText(/缺少必要依赖/)).toBeNull();
    await user.click(screen.getByRole('button', { name: '设置' }));
    await screen.findByText('缺少 libass，无法烧录字幕');
    await expandSettingsChecklist(user);
    expect(await screen.findByText(/请安装支持 ass 滤镜（libass）的 ffmpeg/)).toBeVisible();
  });

  it('switches between 工作台 and 设置, shows missing ffmpeg guidance, picks folder, tests DeepSeek, and persists settings across reload', async () => {
    const user = userEvent.setup();
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('win32'),
      binaries: { ffmpeg: binaryNotFound },
      desktopShell: {
        async pickFolder() {
          return 'E:\\YouTube\\BiReel';
        },
      },
    });
    harnesses.push(backend);

    const { unmount } = render(<App apiBaseUrl={backend.baseUrl} />);

    expect(screen.getByRole('button', { name: '工作台' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '设置' })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/缺少必要依赖/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '前往设置' }));

    await waitFor(() => {
      expect(screen.getByText('2026.08.19')).toBeInTheDocument();
      expect(screen.getByText('winget install Gyan.FFmpeg')).toBeInTheDocument();
    });

    await expandSettingsChecklist(user);
    expect(screen.queryByText(/请手动输入路径/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '选择文件夹' }));
    const downloadDirInput = instanceOf(screen.getByLabelText('默认下载路径'), HTMLInputElement);
    await waitFor(() => {
      expect(downloadDirInput.value).toBe('E:\\YouTube\\BiReel');
    });

    const apiKeyInput = instanceOf(screen.getByLabelText('DeepSeek API Key'), HTMLInputElement);
    await user.type(apiKeyInput, 'sk-frontend-secret-9876');

    await user.click(screen.getByRole('button', { name: /高级选项/ }));
    const baseUrlInput = instanceOf(screen.getByLabelText('DeepSeek Base URL'), HTMLInputElement);
    const modelInput = instanceOf(screen.getByLabelText('模型名称'), HTMLInputElement);
    expect(modelInput.value).toBe('deepseek-flash');

    await user.clear(baseUrlInput);
    await user.type(baseUrlInput, stub.baseUrl);

    await user.click(screen.getByRole('button', { name: '测试连通性' }));
    await waitFor(() => {
      expect(screen.getByText(/连接成功/)).toBeInTheDocument();
    });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]?.bodyJson).toMatchObject({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
    });

    await user.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText(/设置已保存/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
    });

    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(instanceOf(screen.getByLabelText('默认下载路径'), HTMLInputElement).value).toBe('E:\\YouTube\\BiReel');
      expect(screen.getByText(/^已配置 · /)).toBeInTheDocument();
      expect(screen.getByLabelText('DeepSeek API Key')).toHaveAttribute('placeholder', 'sk-f****9876（留空不变）');
    });

    expect(document.body.textContent).not.toContain('sk-frontend-secret-9876');
  });
});
