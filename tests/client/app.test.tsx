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
