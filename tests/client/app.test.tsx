import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/client/App.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { instanceOf } from '../helpers/narrow.js';
import { createFakeHostPlatform } from '../helpers/fakeHostPlatform.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { createDeferred } from '../helpers/lifecycleJobs.js';

const INSPECTED_VIDEO_JSON = JSON.stringify({
  id: 'jNQXAC9IVRw',
  title: 'Silent Nature Footage',
  channel: 'Nature 4K',
  thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg',
  duration: 95,
  formats: [
    { format_id: '22', ext: 'mp4', vcodec: 'avc1', acodec: 'mp4a', height: 720, fps: 30, filesize: 20_000_000 },
  ],
  subtitles: {},
  automatic_captions: {},
});
const VIDEO_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

describe('BiReel React UI integration (against real backend)', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    cleanup();
    while (harnesses.length > 0) {
      await harnesses.pop()?.cleanup();
    }
    while (stubs.length > 0) {
      await stubs.pop()?.close();
    }
  });

  it('keeps the typed link and the inspected video on 工作台 after visiting 设置', async () => {
    const user = userEvent.setup();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({ inspect: () => ({ stdout: INSPECTED_VIDEO_JSON }) }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);

    await user.type(screen.getByLabelText('YouTube 视频链接'), VIDEO_URL);
    await user.click(screen.getByRole('button', { name: '解析' }));
    expect(await screen.findByText('Silent Nature Footage')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '工作台' }));

    expect(instanceOf(screen.getByLabelText('YouTube 视频链接'), HTMLInputElement).value).toBe(VIDEO_URL);
    expect(screen.getByText('Silent Nature Footage')).toBeInTheDocument();
  });

  it('shows an inspection that finished while 设置 was open once the user returns to 工作台', async () => {
    const user = userEvent.setup();
    const inspectGate = createDeferred();
    const backend = await createTestApp({
      fakeYtDlp: createFakeYtDlp({
        inspect: async () => {
          await inspectGate.promise;
          return { stdout: INSPECTED_VIDEO_JSON };
        },
      }),
    });
    harnesses.push(backend);
    render(<App apiBaseUrl={backend.baseUrl} />);

    await user.type(screen.getByLabelText('YouTube 视频链接'), VIDEO_URL);
    await user.click(screen.getByRole('button', { name: '解析' }));
    await user.click(screen.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('button', { name: '保存设置' })).toBeInTheDocument();

    inspectGate.resolve();
    await user.click(screen.getByRole('button', { name: '工作台' }));

    expect(await screen.findByText('Silent Nature Footage')).toBeInTheDocument();
  });

  it('switches between 工作台 and 设置, shows missing ffmpeg guidance, picks folder, tests DeepSeek, and persists settings across reload', async () => {
    const user = userEvent.setup();
    const stub = await createDeepSeekStubServer();
    stubs.push(stub);

    const backend = await createTestApp({
      hostPlatform: createFakeHostPlatform('win32'),
      hostOverrides: {
        async checkYtDlp(customPath) {
          return {
            available: true,
            version: '2026.08.19',
            resolvedPath: customPath || 'yt-dlp',
          };
        },
        async checkFfmpeg(customPath) {
          return {
            available: false,
            version: null,
            resolvedPath: customPath || 'ffmpeg',
            error: 'ENOENT',
          };
        },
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
    await waitFor(() => {
      expect(screen.getByText(/设置已保存/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '保存设置' })).toBeEnabled();
    });

    unmount();
    render(<App apiBaseUrl={backend.baseUrl} initialTab="settings" />);

    await waitFor(() => {
      expect(instanceOf(screen.getByLabelText('默认下载路径'), HTMLInputElement).value).toBe('E:\\YouTube\\BiReel');
      expect(screen.getByText('已配置')).toBeInTheDocument();
      expect(screen.getByText('sk-f****9876')).toBeInTheDocument();
    });

    expect(document.body.textContent).not.toContain('sk-frontend-secret-9876');
  });
});
